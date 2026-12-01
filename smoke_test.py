r"""
ComplyBase End-to-End Smoke Test
Run from project root with:
  python -m backend.smoke_test
(or .\backend\venv\Scripts\python.exe -m backend.smoke_test)

Checks:
1. GET /health -> status ok, gemini_configured true, gemini_ok true
2. POST /chat -> English, Kannada, Hindi replies
3. POST /scan-document -> valid invoice PDF (200), non-invoice PDF (422), .txt file (400)
"""

import sys
import httpx

BASE_URL = "http://127.0.0.1:8000"


def make_pdf_bytes(lines):
    """Build a minimal valid single-page PDF in memory."""
    text_cmds = ["BT", "/F1 12 Tf", "50 750 Td", "18 TL"]
    for i, line in enumerate(lines):
        escaped = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        text_cmds.append(f"({escaped}) Tj" if i == 0 else f"T* ({escaped}) Tj")
    text_cmds.append("ET")
    stream = "\n".join(text_cmds).encode("latin-1")

    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
        f"4 0 obj\n<< /Length {len(stream)} >>\nstream\n".encode("ascii") + stream + b"\nendstream\nendobj\n",
        b"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objs:
        offsets.append(len(pdf))
        pdf.extend(obj)
    xref_pos = len(pdf)
    pdf.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets[1:]:
        pdf.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    pdf.extend(f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii"))
    return bytes(pdf)


def run():
    results = []
    client = httpx.Client(base_url=BASE_URL, timeout=35.0)

    # 1. /health
    try:
        r = client.get("/health")
        d = r.json()
        ok = r.status_code == 200 and d.get("status") == "ok" and d.get("gemini_configured") and d.get("gemini_ok")
        results.append(("GET /health", ok, str(d)))
    except Exception as exc:
        results.append(("GET /health", False, str(exc)))

    # 2. /chat in English, Kannada, Hindi
    for lang in ("English", "Kannada", "Hindi"):
        try:
            r = client.post(
                "/chat",
                json={"message": "What is GST?", "name": "DemoUser", "language": lang, "history": []},
            )
            d = r.json()
            ok = r.status_code == 200 and d.get("source") == "gemini" and bool(d.get("reply"))
            results.append((f"POST /chat ({lang})", ok, f"source={d.get('source')}, len={len(d.get('reply',''))}"))
        except Exception as exc:
            results.append((f"POST /chat ({lang})", False, str(exc)))

    # 3. /scan-document valid invoice
    inv_pdf = make_pdf_bytes([
        "TAX INVOICE - GST BILL",
        "Vendor: Kaveri Hardware Stores",
        "GSTIN: 29ABCDE1234F1Z5",
        "Invoice Date: 2026-11-15",
        "Due Date: 2026-12-05",
        "GST Amount: INR 1800.00",
        "Total Amount: INR 11800.00",
    ])
    try:
        r = client.post("/scan-document", files={"file": ("invoice.pdf", inv_pdf, "application/pdf")})
        d = r.json()
        ok = (
            r.status_code == 200
            and d.get("is_business_document") is True
            and d.get("total_amount") == 11800.0
            and d.get("gstin") == "29ABCDE1234F1Z5"
        )
        results.append(("POST /scan-document (invoice PDF)", ok, f"status={r.status_code}, vendor={d.get('vendor_name')}, total={d.get('total_amount')}"))
    except Exception as exc:
        results.append(("POST /scan-document (invoice PDF)", False, str(exc)))

    # 4. /scan-document non-invoice PDF
    non_inv = make_pdf_bytes([
        "TEAM MEETING AGENDA",
        "Topic: Hackathon pitch rehearsal and slide timing.",
        "No financial transaction or tax details included.",
    ])
    try:
        r = client.post("/scan-document", files={"file": ("agenda.pdf", non_inv, "application/pdf")})
        ok = r.status_code == 422
        results.append(("POST /scan-document (non-invoice PDF)", ok, f"status={r.status_code}, detail={r.json().get('detail')}"))
    except Exception as exc:
        results.append(("POST /scan-document (non-invoice PDF)", False, str(exc)))

    # 5. /scan-document invalid .txt file
    try:
        r = client.post("/scan-document", files={"file": ("notes.txt", b"hello", "text/plain")})
        ok = r.status_code == 400
        results.append(("POST /scan-document (.txt reject)", ok, f"status={r.status_code}, detail={r.json().get('detail')}"))
    except Exception as exc:
        results.append(("POST /scan-document (.txt reject)", False, str(exc)))

    all_pass = True
    for name, passed, info in results:
        tag = "PASS" if passed else "FAIL"
        if not passed:
            all_pass = False
        print(f"[{tag}] {name}: {info}")

    sys.exit(0 if all_pass else 1)


if __name__ == "__main__":
    run()
