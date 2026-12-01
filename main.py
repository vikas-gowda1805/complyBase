"""
ComplyBase FastAPI Backend
- GET  /health (status, service, gemini_configured, gemini_ok, firebase_auth_enforced)
- POST /chat (accepts: message, name, language, history; fallback FAQ if AI unavailable)
- POST /scan-document (JPG, PNG, WEBP, PDF up to 5 MB -> Gemini vision/doc extraction)
- Loads backend/.env explicitly via python-dotenv (never relies on working directory)
- Runs startup .env validation + tiny Gemini self-test, supports automatic model fallback
- Includes per-IP rate limiting, strict CORS, optional Firebase ID token verification
  for both guest and email users, and global exception handling.
"""

import base64
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from datetime import datetime
import json
import os
import re
import time
from typing import Any, Dict, List, Optional

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, File, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

ENV_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
load_dotenv(dotenv_path=ENV_PATH, override=True)


def clean_env_val(name: str, default: str = "") -> str:
    """Read an environment variable and strip whitespace and surrounding quotes."""
    raw = os.getenv(name, default)
    return raw.strip().strip('"').strip("'").strip()


GEMINI_API_KEY = clean_env_val("GEMINI_API_KEY") or clean_env_val("GOOGLE_API_KEY")
GEMINI_MODEL = clean_env_val("GEMINI_MODEL", "gemini-flash-lite-latest") or "gemini-flash-lite-latest"
RATE_LIMIT_PER_MINUTE = int(clean_env_val("RATE_LIMIT_PER_MINUTE", "25") or "25")
REQUIRE_FIREBASE_AUTH = clean_env_val("REQUIRE_FIREBASE_AUTH", "false").lower() == "true"
FIREBASE_WEB_API_KEY = clean_env_val("FIREBASE_WEB_API_KEY")
FIREBASE_SERVICE_ACCOUNT_PATH = clean_env_val("FIREBASE_SERVICE_ACCOUNT_PATH")

FALLBACK_GEMINI_MODELS = [
    "gemini-flash-lite-latest",
    "gemini-3-flash-preview",
    "gemini-flash-latest",
    "gemini-3.8-flash",
    "gemini-2.5-flash",
]

# Track startup self-check status without ever exposing keys
GEMINI_CONFIGURED = bool(GEMINI_API_KEY) and not GEMINI_API_KEY.startswith("YOUR_")
GEMINI_OK = False
ACTIVE_GEMINI_MODEL = GEMINI_MODEL

MAX_UPLOAD_BYTES = 5 * 1024 * 1024  # 5 MB
ALLOWED_MIME_TYPES = {
    "image/jpeg": "image/jpeg",
    "image/jpg": "image/jpeg",
    "image/png": "image/png",
    "image/webp": "image/webp",
    "application/pdf": "application/pdf",
}
ALLOWED_EXTENSIONS = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".pdf": "application/pdf",
}
GSTIN_REGEX = re.compile(r"^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$")

raw_origins = clean_env_val("ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173")
ALLOWED_ORIGINS = [origin.strip() for origin in raw_origins.split(",") if origin.strip()]

# Optional firebase-admin initialization (only when REQUIRE_FIREBASE_AUTH=true and file path set)
firebase_auth_mod = None
if REQUIRE_FIREBASE_AUTH and FIREBASE_SERVICE_ACCOUNT_PATH:
    try:
        import firebase_admin  # type: ignore
            from firebase_admin import auth as fb_auth, credentials  # type: ignore

        if not firebase_admin._apps:
            cred = credentials.Certificate(FIREBASE_SERVICE_ACCOUNT_PATH)
            firebase_admin.initialize_app(cred)
        firebase_auth_mod = fb_auth
    except Exception as exc:
        print(f"[ComplyBase] Optional firebase-admin disabled: {exc}", flush=True)


def get_candidate_models() -> List[str]:
    """Build ordered, deduplicated list of Gemini models starting with active/configured."""
    ordered = [ACTIVE_GEMINI_MODEL, GEMINI_MODEL, *FALLBACK_GEMINI_MODELS]
    seen = set()
    result = []
    for m in ordered:
        if m and m not in seen:
            seen.add(m)
            result.append(m)
    return result


def validate_env_on_startup() -> List[str]:
    """Validate backend/.env lines without ever printing secret values."""
    warnings: List[str] = []

    if not os.path.exists(ENV_PATH):
        warnings.append("backend/.env not found. Copy backend/.env.example to backend/.env.")
    else:
        with open(ENV_PATH, "r", encoding="utf-8") as f:
            for lineno, raw_line in enumerate(f, start=1):
                line = raw_line.strip()
                if not line or line.startswith("#"):
                    continue
                if "=" not in line or "{" in line or "};" in line:
                    warnings.append(
                        f"Malformed line {lineno} in backend/.env: expected pure NAME=value format."
                    )

    if not GEMINI_CONFIGURED:
        warnings.append("GEMINI_API_KEY is missing or still a placeholder in backend/.env.")
    if REQUIRE_FIREBASE_AUTH and (
        (not FIREBASE_WEB_API_KEY or FIREBASE_WEB_API_KEY.startswith("YOUR_"))
        and not FIREBASE_SERVICE_ACCOUNT_PATH
    ):
        warnings.append(
            "REQUIRE_FIREBASE_AUTH=true requires FIREBASE_WEB_API_KEY (or FIREBASE_SERVICE_ACCOUNT_PATH) in backend/.env."
        )

    if warnings:
        for msg in warnings:
            print(f"[ComplyBase Env Check] WARNING: {msg}", flush=True)
    else:
        print("[ComplyBase Env Check] backend/.env validated successfully.", flush=True)
    return warnings


async def run_gemini_self_test() -> bool:
    """Send one tiny startup prompt to Gemini and record whether the key works."""
    global GEMINI_OK, ACTIVE_GEMINI_MODEL
    if not GEMINI_CONFIGURED:
        GEMINI_OK = False
        print("[ComplyBase Gemini Check] Skipped (key not configured).", flush=True)
        return False

    test_payload = {
        "contents": [{"role": "user", "parts": [{"text": "Reply with OK"}]}],
        "generationConfig": {"maxOutputTokens": 8},
    }
    async with httpx.AsyncClient(timeout=12.0) as client:
        for model in get_candidate_models():
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            try:
                res = await client.post(url, params={"key": GEMINI_API_KEY}, json=test_payload)
                if res.status_code == 200:
                    ACTIVE_GEMINI_MODEL = model
                    GEMINI_OK = True
                    print(f"[ComplyBase Gemini Check] OK using model '{model}'.", flush=True)
                    return True
                if res.status_code in (400, 401, 403):
                    GEMINI_OK = False
                    print(
                        f"[ComplyBase Gemini Check] Failed (HTTP {res.status_code} on '{model}'). Check GEMINI_API_KEY.",
                        flush=True,
                    )
                    return False
                print(
                    f"[ComplyBase Gemini Check] Model '{model}' returned HTTP {res.status_code}, trying fallback...",
                    flush=True,
                )
            except Exception as exc:
                print(
                    f"[ComplyBase Gemini Check] Model '{model}' error ({type(exc).__name__}), trying fallback...",
                    flush=True,
                )

    GEMINI_OK = False
    print("[ComplyBase Gemini Check] All candidate Gemini models failed.", flush=True)
    return False


@asynccontextmanager
async def lifespan(_app: FastAPI):
    validate_env_on_startup()
    await run_gemini_self_test()
    yield


app = FastAPI(title="ComplyBase AI Backend", version="1.3.0", lifespan=lifespan)


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    """Catch any unhandled exception so no request ever crashes the server."""
    print(
        f"[ComplyBase Server Error] {request.method} {request.url.path}: {type(exc).__name__}: {exc}",
        flush=True,
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "An unexpected server error occurred. Please try again."},
    )


# Strict CORS restricted to the ComplyBase frontend origin(s)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)

# In-memory sliding-window rate limiter per client IP
_ip_requests: Dict[str, deque] = defaultdict(deque)


def check_rate_limit(client_ip: str) -> None:
    """Allow up to RATE_LIMIT_PER_MINUTE requests per 60-second window per IP."""
    now = time.time()
    bucket = _ip_requests[client_ip]
    while bucket and now - bucket[0] > 60:
        bucket.popleft()
    if len(bucket) >= RATE_LIMIT_PER_MINUTE:
        raise HTTPException(
            status_code=429,
            detail="Too many requests. Please wait a minute and try again.",
        )
    bucket.append(now)


async def verify_optional_firebase_token(authorization: Optional[str]) -> Optional[str]:
    """
    Verify Firebase ID token when REQUIRE_FIREBASE_AUTH=true.
    Accepts BOTH anonymous (guest) and email/Google users regardless of email_verified.
    """
    if not REQUIRE_FIREBASE_AUTH:
        return None
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Please sign in first (missing Firebase token).")
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Empty Firebase authorization token.")

    if firebase_auth_mod is not None:
        try:
            decoded = firebase_auth_mod.verify_id_token(token)
            return decoded.get("uid")
        except Exception:
            raise HTTPException(status_code=401, detail="Invalid or expired Firebase session token.")

    if FIREBASE_WEB_API_KEY and not FIREBASE_WEB_API_KEY.startswith("YOUR_"):
        lookup_url = "https://identitytoolkit.googleapis.com/v1/accounts:lookup"
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                res = await client.post(
                    lookup_url,
                    params={"key": FIREBASE_WEB_API_KEY},
                    json={"idToken": token},
                )
            if res.status_code != 200:
                raise HTTPException(status_code=401, detail="Invalid or expired Firebase session.")
            users = res.json().get("users") or []
            if not users:
                raise HTTPException(status_code=401, detail="Firebase user session not found.")
            # Do NOT require emailVerified — both guest and unverified email users are allowed
            return users[0].get("localId")
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=503, detail="Could not verify Firebase session right now.")

    raise HTTPException(
        status_code=500,
        detail="REQUIRE_FIREBASE_AUTH is true, but FIREBASE_WEB_API_KEY is not configured in backend/.env.",
    )


async def post_to_gemini_with_fallback(payload: Dict[str, Any], timeout: float = 25.0) -> Dict[str, Any]:
    """Send request to Gemini trying active/configured model and automatic fallbacks."""
    global ACTIVE_GEMINI_MODEL, GEMINI_OK
    if not GEMINI_CONFIGURED:
        raise HTTPException(
            status_code=500,
            detail="AI scanner is not configured yet. Add GEMINI_API_KEY in backend/.env.",
        )

    last_status = None
    async with httpx.AsyncClient(timeout=timeout) as client:
        for model in get_candidate_models():
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            try:
                res = await client.post(url, params={"key": GEMINI_API_KEY}, json=payload)
                if res.status_code == 200:
                    ACTIVE_GEMINI_MODEL = model
                    GEMINI_OK = True
                    return res.json()
                last_status = res.status_code
                if res.status_code in (401, 403):
                    GEMINI_OK = False
                    raise HTTPException(
                        status_code=500,
                        detail=f"Gemini API rejected the key (HTTP {res.status_code}). Check GEMINI_API_KEY in backend/.env.",
                    )
                print(
                    f"[ComplyBase Gemini] Model '{model}' returned HTTP {res.status_code}, trying fallback...",
                    flush=True,
                )
            except HTTPException:
                raise
            except Exception as exc:
                print(
                    f"[ComplyBase Gemini] Model '{model}' failed ({type(exc).__name__}), trying fallback...",
                    flush=True,
                )

    raise HTTPException(
        status_code=500,
        detail=f"Gemini AI request failed (last status {last_status or 'timeout'}). Please retry in a moment.",
    )


# ============================================================================
# CHATBOT ENDPOINT (/chat)
# ============================================================================
class ChatMessageItem(BaseModel):
    role: str = "user"
    content: str = ""


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=1200)
    name: str = Field(default="Friend", max_length=80)
    language: str = Field(default="English", max_length=40)
    history: List[ChatMessageItem] = Field(default_factory=list)


def get_fallback_reply(message: str, name: str, language: str) -> str:
    """Friendly GST & TDS FAQ fallback so /chat never crashes if Gemini is unavailable."""
    q = message.lower()

    if "tds" in q or "281" in q or "194" in q:
        base = (
            f"Hi {name}! TDS (Tax Deducted at Source) applies when you make certain payments like "
            "shop rent above ₹50,000/month, contractor bills, or professional fees. "
            "You deposit deducted TDS by the 7th of the next month using Challan 281, and file quarterly returns (24Q/26Q)."
        )
    elif "deadline" in q or "date" in q or "gstr" in q or "due" in q:
        base = (
            f"Hi {name}! Key monthly GST & TDS dates in India:\n"
            "• 7th of next month: TDS deposit (Challan 281)\n"
            "• 11th of next month: GSTR-1 (sales bills)\n"
            "• 14th of next month: Check GSTR-2B purchase credit\n"
            "• 20th of next month: GSTR-3B return & tax payment."
        )
    elif "itc" in q or "credit" in q:
        base = (
            f"Hi {name}! Input Tax Credit (ITC) lets you subtract the GST you already paid on business purchases "
            "from the GST you collected on sales. Always verify your supplier's GSTIN and check GSTR-2B before filing GSTR-3B."
        )
    elif "gst" in q:
        base = (
            f"Hi {name}! GST (Goods and Services Tax) is a single tax on sales and purchases. "
            "If your business is registered, you charge GST on invoices, claim credit (ITC) on eligible supplier bills, "
            "and file GSTR-1 (11th) and GSTR-3B (20th) every month (or quarterly under QRMP)."
        )
    else:
        base = (
            f"Hi {name}! I can help explain GST invoices, Input Tax Credit (ITC), TDS Challan 281, "
            "and upcoming monthly filing deadlines in simple words. Try asking about 'GST deadlines', 'TDS', or 'ITC'."
        )

    if language.lower().startswith("kannada"):
        return f"[ಕನ್ನಡ / Simple Guide]\n{base}"
    if language.lower().startswith("hindi"):
        return f"[हिन्दी / Simple Guide]\n{base}"
    return base


async def call_gemini_chat(req: ChatRequest) -> str:
    """Call Gemini API asynchronously with conversation history."""
    system_prompt = (
        f"You are ComplyBase AI, a friendly, warm GST and TDS compliance assistant for small and micro businesses in India. "
        f"Address the user as {req.name}. Reply clearly in {req.language} using simple everyday words, "
        f"short bullet points, and practical next steps. Avoid confusing legal jargon."
    )

    contents: List[Dict[str, Any]] = []
    for item in req.history[-8:]:
        role = "model" if item.role == "assistant" else "user"
        text = item.content.strip()
        if text:
            contents.append({"role": role, "parts": [{"text": text}]})
    contents.append({"role": "user", "parts": [{"text": req.message.strip()}]})

    payload = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": contents,
        "generationConfig": {"temperature": 0.4, "maxOutputTokens": 600},
    }

    data = await post_to_gemini_with_fallback(payload, timeout=20.0)
    candidates = data.get("candidates") or []
    parts = candidates[0].get("content", {}).get("parts", []) if candidates else []
    reply_text = "".join(p.get("text", "") for p in parts).strip()
    if not reply_text:
        raise RuntimeError("Empty Gemini chat response")
    return reply_text


# ============================================================================
# DOCUMENT SCANNER HELPERS & ENDPOINT (/scan-document)
# ============================================================================
SCAN_PROMPT = """You are a careful Indian GST and TDS document reader for small businesses.
Examine the uploaded image or PDF carefully.
Return ONLY raw JSON (no markdown, no explanation) with these exact keys:
{
  "is_business_document": boolean,
  "document_type": string or null,
  "vendor_name": string or null,
  "total_amount": number or null,
  "gst_amount": number or null,
  "tds_amount": number or null,
  "gstin": string or null,
  "invoice_date": string or null,
  "due_date": string or null,
  "plain_summary": string or null,
  "next_step": string or null
}

Strict rules:
1. Set "is_business_document" to true ONLY if this is an invoice, tax bill, utility bill, receipt, credit/debit note, or tax challan (like GST invoice or TDS Challan 281). If it is a general article, prompt sheet, resume, photo, or unrelated PDF, set "is_business_document" to false and all other fields to null.
2. NEVER guess or invent values. Use null for any field not clearly visible in the document.
3. For amounts, output plain numbers in INR (e.g. 29500 or 1440.50), without currency symbols or commas.
4. For gstin, output the exact 15-character Indian GSTIN if visible, otherwise null.
5. For invoice_date and due_date, format as YYYY-MM-DD if visible, otherwise null.
6. "plain_summary": 2 to 3 simple everyday sentences explaining what this document is and what it charges.
7. "next_step": one practical action the small business owner should take next in simple words.
"""


def strip_markdown_fences(raw_text: str) -> str:
    """Remove ```json ... ``` or ``` ... ``` wrappers if Gemini adds them."""
    cleaned = raw_text.strip()
    fence_match = re.match(r"^```(?:json)?\s*(.*?)\s*```$", cleaned, flags=re.DOTALL | re.IGNORECASE)
    if fence_match:
        return fence_match.group(1).strip()
    return cleaned


def validate_number(value: Any) -> Optional[float]:
    """Coerce numeric values safely; return None if missing or invalid."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        num = float(value)
        return round(num, 2) if num >= 0 else None
    if isinstance(value, str):
        cleaned = re.sub(r"[₹,\s]", "", value.strip())
        if not cleaned:
            return None
        try:
            num = float(cleaned)
            return round(num, 2) if num >= 0 else None
        except ValueError:
            return None
    return None


def validate_gstin(value: Any) -> Optional[str]:
    """Validate 15-character Indian GSTIN format; return None if invalid."""
    if not isinstance(value, str):
        return None
    candidate = re.sub(r"\s+", "", value).upper()
    if GSTIN_REGEX.match(candidate):
        return candidate
    return None


def validate_date_str(value: Any) -> Optional[str]:
    """Validate and normalize date to YYYY-MM-DD; return None if invalid."""
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None
    for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%d %b %Y", "%d %B %Y", "%Y/%m/%d"):
        try:
            parsed = datetime.strptime(raw, fmt)
            return parsed.strftime("%Y-%m-%d")
        except ValueError:
            continue
    return None


def clean_optional_text(value: Any, max_len: int = 400) -> Optional[str]:
    """Trim optional string fields; return None if blank."""
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text or text.lower() == "null":
        return None
    return text[:max_len]


def resolve_mime_type(file: UploadFile) -> Optional[str]:
    """Determine allowed MIME type from content_type or file extension."""
    ctype = (file.content_type or "").lower().strip()
    if ctype in ALLOWED_MIME_TYPES:
        return ALLOWED_MIME_TYPES[ctype]
    filename = (file.filename or "").lower().strip()
    _, ext = os.path.splitext(filename)
    return ALLOWED_EXTENSIONS.get(ext)


async def call_gemini_scan(file_bytes: bytes, mime_type: str) -> Dict[str, Any]:
    """Send uploaded image or PDF bytes to Gemini and parse validated JSON."""
    encoded_data = base64.b64encode(file_bytes).decode("ascii")
    payload = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"text": SCAN_PROMPT},
                    {"inline_data": {"mime_type": mime_type, "data": encoded_data}},
                ],
            }
        ],
        "generationConfig": {
            "temperature": 0.1,
            "maxOutputTokens": 900,
            "responseMimeType": "application/json",
        },
    }

    data = await post_to_gemini_with_fallback(payload, timeout=35.0)
    candidates = data.get("candidates") or []
    parts = candidates[0].get("content", {}).get("parts", []) if candidates else []
    raw_text = "".join(p.get("text", "") for p in parts).strip()
    if not raw_text:
        raise HTTPException(
            status_code=500,
            detail="The AI scanner returned an empty response. Please try a clearer image or PDF.",
        )

    cleaned_json = strip_markdown_fences(raw_text)
    try:
        parsed = json.loads(cleaned_json)
    except json.JSONDecodeError:
        raise HTTPException(
            status_code=500,
            detail="AI scanner could not return valid JSON for this file. Please try a clearer invoice or PDF.",
        )

    if not isinstance(parsed, dict):
        raise HTTPException(
            status_code=500,
            detail="Unexpected response format from AI scanner. Please try again.",
        )

    is_biz = parsed.get("is_business_document") is True
    if not is_biz:
        return {
            "is_business_document": False,
            "message": "This doesn't look like an invoice, bill or challan.",
            "document_type": None,
            "vendor_name": None,
            "total_amount": None,
            "gst_amount": None,
            "tds_amount": None,
            "gstin": None,
            "invoice_date": None,
            "due_date": None,
            "plain_summary": None,
            "next_step": None,
        }

    return {
        "is_business_document": True,
        "document_type": clean_optional_text(parsed.get("document_type"), 120),
        "vendor_name": clean_optional_text(parsed.get("vendor_name"), 140),
        "total_amount": validate_number(parsed.get("total_amount")),
        "gst_amount": validate_number(parsed.get("gst_amount")),
        "tds_amount": validate_number(parsed.get("tds_amount")),
        "gstin": validate_gstin(parsed.get("gstin")),
        "invoice_date": validate_date_str(parsed.get("invoice_date")),
        "due_date": validate_date_str(parsed.get("due_date")),
        "plain_summary": clean_optional_text(parsed.get("plain_summary"), 600),
        "next_step": clean_optional_text(parsed.get("next_step"), 400),
    }


@app.get("/health")
def health_check():
    return {
        "status": "ok",
        "service": "complybase-backend",
        "gemini_configured": GEMINI_CONFIGURED,
        "gemini_ok": GEMINI_OK,
        "firebase_auth_enforced": REQUIRE_FIREBASE_AUTH,
    }


@app.post("/chat")
async def chat_endpoint(
    payload: ChatRequest,
    request: Request,
    authorization: Optional[str] = Header(default=None),
):
    client_ip = request.client.host if request.client else "unknown"
    check_rate_limit(client_ip)
    await verify_optional_firebase_token(authorization)

    try:
        reply = await call_gemini_chat(payload)
        return {"reply": reply, "source": "gemini"}
    except Exception as exc:
        print(f"[ComplyBase Chat Fallback] Using FAQ fallback ({type(exc).__name__}: {exc})", flush=True)
        fallback = get_fallback_reply(payload.message, payload.name, payload.language)
        return {"reply": fallback, "source": "fallback"}


@app.post("/scan-document")
async def scan_document_endpoint(
    request: Request,
    file: UploadFile = File(...),
    authorization: Optional[str] = Header(default=None),
):
    client_ip = request.client.host if request.client else "unknown"
    check_rate_limit(client_ip)
    await verify_optional_firebase_token(authorization)

    mime_type = resolve_mime_type(file)
    if not mime_type:
        raise HTTPException(
            status_code=400,
            detail="Unsupported file type. Please upload a JPG, PNG, WEBP image or PDF file.",
        )

    file_bytes = await file.read(MAX_UPLOAD_BYTES + 1)
    if not file_bytes:
        raise HTTPException(
            status_code=400,
            detail="The uploaded file is empty. Please choose a valid invoice or PDF.",
        )
    if len(file_bytes) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=400,
            detail="File is too large. Maximum allowed size is 5 MB.",
        )

    result = await call_gemini_scan(file_bytes, mime_type)
    if not result["is_business_document"]:
        raise HTTPException(
            status_code=422,
            detail="This doesn't look like an invoice, bill or challan.",
        )

    return result
