/**
 * ============================================================================
 * ComplyBase — Main Application Logic
 * Plain ES Module JavaScript with Firebase Authentication (Email/Password,
 * Google, Anonymous Guest + linkWithCredential), Cloud Firestore per-user data,
 * Lucide icons, and FastAPI AI Chatbot integration (http://localhost:8000).
 * ============================================================================
 */

import { createIcons, icons } from "lucide";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  signInAnonymously,
  sendPasswordResetEmail,
  sendEmailVerification,
  EmailAuthProvider,
  linkWithCredential,
  linkWithPopup,
  signOut,
  updateProfile
} from "firebase/auth";
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  collection,
  getDocs,
  addDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp
} from "firebase/firestore";
import {
  auth,
  db,
  googleProvider,
  isFirebaseConfigured
} from "./firebase-config.js";

// ============================================================================
// CONFIGURATION & STARTER SAMPLE ITEMS (Users can edit or delete any item)
// ============================================================================
const API_BASE_URL = "http://localhost:8000";
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const STARTER_DEADLINES = [
  {
    title: "TDS Payment (Challan 281)",
    type: "TDS",
    date: "2026-12-07",
    done: false,
    reminderEnabled: true,
    plainDesc: "Deposit tax deducted on rent, contractor, or professional fees."
  },
  {
    title: "GSTR-1 (Outward Sales Return)",
    type: "GST",
    date: "2026-12-11",
    done: false,
    reminderEnabled: true,
    plainDesc: "Summary of all sales bills issued by your business last month."
  },
  {
    title: "GSTR-2B Purchase Credit Match",
    type: "GST",
    date: "2026-12-14",
    done: false,
    reminderEnabled: false,
    plainDesc: "Check that your suppliers uploaded their bills so you keep full ITC."
  },
  {
    title: "GSTR-3B (Monthly Tax Payment)",
    type: "GST",
    date: "2026-12-20",
    done: false,
    reminderEnabled: false,
    plainDesc: "Monthly GST summary return and balance tax payment after ITC."
  }
];

const STARTER_DOCUMENTS = [
  {
    billName: "November Electricity & Utility GST Bill",
    vendor: "BESCOM Commercial Supply",
    amount: 9440,
    gstAmount: 1440,
    month: "Nov 2026",
    status: "missing",
    action: "Upload to claim eligible GST Input Tax Credit before GSTR-3B."
  },
  {
    billName: "Shop Rent Receipt & Owner PAN Copy",
    vendor: "Shop Landlord",
    amount: 25000,
    gstAmount: 0,
    month: "Nov 2026",
    status: "incomplete",
    action: "Needed for TDS Section 194I check if monthly rent exceeds threshold."
  },
  {
    billName: "Wholesaler Credit Note (#CN-108)",
    vendor: "Shree Ganesh Wholesale Mart",
    amount: 4200,
    gstAmount: 640,
    month: "Nov 2026",
    status: "missing",
    action: "Required to adjust returned goods in your purchase register."
  }
];

const STARTER_TASKS = [
  {
    title: "Match supplier GSTINs against GSTR-2B statement",
    dueDate: "2026-12-14",
    status: "pending"
  },
  {
    title: "Deposit November TDS via Challan 281",
    dueDate: "2026-12-07",
    status: "pending"
  },
  {
    title: "Export October sales invoices for CA review",
    dueDate: "2026-11-28",
    status: "completed"
  }
];

const STARTER_UNUSUAL_AMOUNTS = [
  {
    vendor: "Metro Packaging & Supplies",
    amount: 64800,
    expectedRange: "₹18,000 – ₹26,000",
    reason: "Invoice total is 2.6x higher than your usual monthly packaging spend.",
    billDate: "2026-11-24",
    resolved: false
  },
  {
    vendor: "Rapid Courier Logistics",
    amount: 14250,
    expectedRange: "₹4,500 – ₹7,000",
    reason: "Possible duplicate freight charge or 18% GST applied twice on line item.",
    billDate: "2026-11-21",
    resolved: false
  }
];

// ============================================================================
// APPLICATION STATE & LOCAL PREVIEW FALLBACK (used only if keys aren't pasted)
// ============================================================================
const LOCAL_SESSION_KEY = "complybase_local_session";
const LOCAL_WORKSPACES_KEY = "complybase_local_workspaces";

const state = {
  user: null,
  authMode: "firebase", // "firebase" | "local"
  pendingSignUpProfile: null,
  profile: {
    name: "Business Owner",
    businessName: "My Business",
    gstin: "",
    email: "",
    phone: "",
    businessType: "Retail / Kirana Shop",
    language: "English",
    isGuest: false,
    createdAtMs: Date.now()
  },
  documents: [], // users/{uid}/documents (status: "complete" | "missing" | "incomplete")
  deadlines: [], // users/{uid}/deadlines
  tasks: [], // users/{uid}/tasks (status: "pending" | "completed")
  unusualAmounts: [], // users/{uid}/unusualAmounts
  chats: [], // users/{uid}/chats
  activePage: "dashboard",
  calendarFilter: "all",
  searchQuery: "",
  backendOnline: false,
  geminiConfigured: false,
  geminiOk: false
};

function isLocalMode() {
  return state.authMode === "local";
}

function cleanText(value, maxLength = 240) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function readLocalWorkspaces() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_WORKSPACES_KEY) || "{}");
  } catch {
    return {};
  }
}

function writeLocalWorkspaces(map) {
  localStorage.setItem(LOCAL_WORKSPACES_KEY, JSON.stringify(map));
}

function createStarterWorkspaceState(profileDefaults) {
  return {
    profile: { ...profileDefaults, createdAtMs: Date.now() },
    documents: STARTER_DOCUMENTS.map((d, i) => ({
      id: `doc-${i + 1}`,
      ...d,
      createdAtMs: Date.now() - i * 1000
    })),
    deadlines: STARTER_DEADLINES.map((d, i) => ({
      id: `dl-${i + 1}`,
      ...d
    })),
    tasks: STARTER_TASKS.map((t, i) => ({
      id: `task-${i + 1}`,
      ...t
    })),
    unusualAmounts: STARTER_UNUSUAL_AMOUNTS.map((u, i) => ({
      id: `unusual-${i + 1}`,
      ...u
    })),
    chats: []
  };
}

function saveLocalWorkspace() {
  if (!isLocalMode() || !state.user?.uid) return;
  const workspaces = readLocalWorkspaces();
  const existing = workspaces[state.user.uid] || {};
  workspaces[state.user.uid] = {
    ...existing,
    profile: state.profile,
    documents: state.documents,
    deadlines: state.deadlines,
    tasks: state.tasks,
    unusualAmounts: state.unusualAmounts,
    chats: state.chats
  };
  writeLocalWorkspaces(workspaces);
}

function enterLocalSession({ uid, profileDefaults, password }) {
  const workspaces = readLocalWorkspaces();
  let ws = workspaces[uid];

  // Ignore guest data older than 30 days
  if (
    ws &&
    profileDefaults.isGuest &&
    ws.profile?.createdAtMs &&
    Date.now() - ws.profile.createdAtMs > THIRTY_DAYS_MS
  ) {
    ws = null;
  }

  if (!ws) {
    ws = createStarterWorkspaceState(profileDefaults);
    if (password) ws.password = password;
    workspaces[uid] = ws;
    writeLocalWorkspaces(workspaces);
  }

  state.authMode = "local";
  state.user = {
    uid,
    email: ws.profile?.email || profileDefaults.email || "",
    isAnonymous: Boolean(ws.profile?.isGuest),
    emailVerified: true
  };
  state.profile = { ...ws.profile };
  // Automatically delete any legacy fake complybase.pdf bill
  const rawDocs = ws.documents || [];
  state.documents = rawDocs.filter((d) => (d.billName || "").toLowerCase() !== "complybase.pdf");
  if (state.documents.length !== rawDocs.length) {
    ws.documents = state.documents;
    workspaces[uid] = ws;
    writeLocalWorkspaces(workspaces);
  }
  state.deadlines = ws.deadlines || [];
  state.tasks = ws.tasks || [];
  state.unusualAmounts = ws.unusualAmounts || [];
  state.chats = ws.chats || [];

  localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify({ uid }));

  el.authLoading.classList.add("hidden");
  el.authGate.classList.add("hidden");
  el.appShell.classList.remove("hidden");

  markAuthReady();
  syncProfileToUI();
  renderAllViews();
}

// ============================================================================
// DOM SHORTCUTS (Preserving every existing ID and required Hard Rule ID)
// ============================================================================
const el = {
  authLoading: document.getElementById("authLoading"),
  authGate: document.getElementById("authGate"),
  appShell: document.getElementById("appShell"),
  firebaseSetupBanner: document.getElementById("firebaseSetupBanner"),

  // Auth controls
  tabSignIn: document.getElementById("tabSignIn"),
  tabSignUp: document.getElementById("tabSignUp"),
  authAlert: document.getElementById("authAlert"),
  signInForm: document.getElementById("signInForm"),
  signUpForm: document.getElementById("signUpForm"),
  forgotForm: document.getElementById("forgotForm"),
  socialAuthBlock: document.getElementById("socialAuthBlock"),
  forgotPasswordBtn: document.getElementById("forgotPasswordBtn"),
  backToSignInBtn: document.getElementById("backToSignInBtn"),
  googleSignInBtn: document.getElementById("googleSignInBtn"),
  guestSignInBtn: document.getElementById("guestSignInBtn"),
  nameAsk: document.getElementById("nameAsk"), // Required ID

  // Banners & Upgrade Modal
  guestBanner: document.getElementById("guestBanner"),
  openUpgradeModalBtn: document.getElementById("openUpgradeModalBtn"),
  verifyEmailBanner: document.getElementById("verifyEmailBanner"),
  verifyEmailText: document.getElementById("verifyEmailText"),
  resendVerifyBtn: document.getElementById("resendVerifyBtn"),
  refreshVerifyBtn: document.getElementById("refreshVerifyBtn"),
  upgradeGuestModal: document.getElementById("upgradeGuestModal"),
  closeUpgradeModalBtn: document.getElementById("closeUpgradeModalBtn"),
  upgradeAlert: document.getElementById("upgradeAlert"),
  upgradeGuestForm: document.getElementById("upgradeGuestForm"),
  upgradeGoogleBtn: document.getElementById("upgradeGoogleBtn"),

  // Navigation & Topbar
  sidebar: document.getElementById("sidebar"),
  sidebarOverlay: document.getElementById("sidebarOverlay"),
  openSidebarBtn: document.getElementById("openSidebarBtn"),
  closeSidebarBtn: document.getElementById("closeSidebarBtn"),
  globalSearch: document.getElementById("globalSearch"),
  languageSelect: document.getElementById("languageSelect"),
  bellBtn: document.getElementById("bellBtn"),
  reminderBadge: document.getElementById("reminderBadge"),
  reminderPopover: document.getElementById("reminderPopover"),
  reminderPopoverList: document.getElementById("reminderPopoverList"),
  themeToggleBtn: document.getElementById("themeToggleBtn"),
  userPill: document.getElementById("userPill"), // Required ID
  userDropdown: document.getElementById("userDropdown"),
  userAvatar: document.getElementById("userAvatar"),
  userPillName: document.getElementById("userPillName"),
  userPillBusiness: document.getElementById("userPillBusiness"),
  dropdownUserName: document.getElementById("dropdownUserName"),
  dropdownUserEmail: document.getElementById("dropdownUserEmail"),
  menuProfileBtn: document.getElementById("menuProfileBtn"),
  logoutBtn: document.getElementById("logoutBtn"),
  backendStatusDot: document.getElementById("backendStatusDot"),
  backendStatusText: document.getElementById("backendStatusText"),
  backendStatusPill: document.getElementById("backendStatusPill"),
  toastBanner: document.getElementById("toastBanner"),

  // Dashboard
  refreshDashBtn: document.getElementById("refreshDashBtn"),
  lastUpdatedLabel: document.getElementById("lastUpdatedLabel"),
  dashPeriodSelect: document.getElementById("dashPeriodSelect"),
  dashRiskValue: document.getElementById("dashRiskValue"),
  dashRiskSub: document.getElementById("dashRiskSub"),
  dashPendingValue: document.getElementById("dashPendingValue"),
  dashBillsValue: document.getElementById("dashBillsValue"),
  dashScoreValue: document.getElementById("dashScoreValue"),
  dashScoreSub: document.getElementById("dashScoreSub"),
  dashNextDueValue: document.getElementById("dashNextDueValue"),
  dashItcValue: document.getElementById("dashItcValue"),
  dashCompletedValue: document.getElementById("dashCompletedValue"),
  capBar1: document.getElementById("capBar1"),
  capBar2: document.getElementById("capBar2"),
  capBar3: document.getElementById("capBar3"),
  statMissingCount: document.getElementById("statMissingCount"),
  statUnusualCount: document.getElementById("statUnusualCount"),
  statVerifiedCount: document.getElementById("statVerifiedCount"),
  dashReminderTotal: document.getElementById("dashReminderTotal"),
  dashWatchlist: document.getElementById("dashWatchlist"),
  dashTotalTaxValue: document.getElementById("dashTotalTaxValue"),
  dashActiveRemValue: document.getElementById("dashActiveRemValue"),
  dashCompletionRate: document.getElementById("dashCompletionRate"),
  recentActivityList: document.getElementById("recentActivityList"),

  // Bill Scanner
  dropZone: document.getElementById("dropZone"),
  billFileInput: document.getElementById("billFileInput"),
  demoScanBtn: document.getElementById("demoScanBtn"),
  scanResultFileName: document.getElementById("scanResultFileName"),
  scanSaveStatus: document.getElementById("scanSaveStatus"),
  scanModeBadge: document.getElementById("scanModeBadge"),
  scanErrorAlert: document.getElementById("scanErrorAlert"),
  scanRetryBtn: document.getElementById("scanRetryBtn"),
  scanLoadingState: document.getElementById("scanLoadingState"),
  scanResultEmpty: document.getElementById("scanResultEmpty"),
  scanResultCard: document.getElementById("scanResultCard"),
  scanDocType: document.getElementById("scanDocType"),
  scanVendor: document.getElementById("scanVendor"),
  scanTotalAmount: document.getElementById("scanTotalAmount"),
  scanTaxAmount: document.getElementById("scanTaxAmount"),
  scanGstin: document.getElementById("scanGstin"),
  scanDates: document.getElementById("scanDates"),
  scanPlainSummaryBox: document.getElementById("scanPlainSummaryBox"),
  scanPlainSummaryText: document.getElementById("scanPlainSummaryText"),
  scanActionText: document.getElementById("scanActionText"),
  saveSampleBtn: document.getElementById("saveSampleBtn"),
  billsHistoryCount: document.getElementById("billsHistoryCount"),
  scannedBillsList: document.getElementById("scannedBillsList"),

  // Missing Docs, Calendar, Tasks, Unusual
  addMissingDocForm: document.getElementById("addMissingDocForm"),
  newDocNameInput: document.getElementById("newDocNameInput"),
  newDocVendorInput: document.getElementById("newDocVendorInput"),
  newDocStatusSelect: document.getElementById("newDocStatusSelect"),
  missingDocsList: document.getElementById("missingDocsList"),
  addDeadlineForm: document.getElementById("addDeadlineForm"),
  newDeadlineTitle: document.getElementById("newDeadlineTitle"),
  newDeadlineType: document.getElementById("newDeadlineType"),
  newDeadlineDate: document.getElementById("newDeadlineDate"),
  deadlineList: document.getElementById("deadlineList"),
  addTaskForm: document.getElementById("addTaskForm"),
  newTaskInput: document.getElementById("newTaskInput"),
  newTaskDue: document.getElementById("newTaskDue"),
  pendingTasksList: document.getElementById("pendingTasksList"),
  completedTasksList: document.getElementById("completedTasksList"),
  pendingTasksCount: document.getElementById("pendingTasksCount"),
  completedTasksCount: document.getElementById("completedTasksCount"),
  unusualList: document.getElementById("unusualList"),

  // AI Chatbot (All required IDs)
  helloName: document.getElementById("helloName"), // Required ID
  botImg: document.getElementById("botImg"), // Required ID
  chatHero: document.getElementById("chatHero"),
  chatToolbar: document.getElementById("chatToolbar"),
  chatLangTag: document.getElementById("chatLangTag"),
  clearChatBtn: document.getElementById("clearChatBtn"),
  chatBox: document.getElementById("chatBox"), // Required ID
  chatForm: document.getElementById("chatForm"),
  chatText: document.getElementById("chatText"), // Required ID
  sendBtn: document.getElementById("sendBtn"), // Required ID
  quickChips: document.getElementById("quickChips"),

  // Profile (Required ID)
  profileForm: document.getElementById("profileForm"), // Required ID
  profileAlert: document.getElementById("profileAlert"),
  profName: document.getElementById("profName"),
  profBusiness: document.getElementById("profBusiness"),
  profGstin: document.getElementById("profGstin"),
  profBusinessType: document.getElementById("profBusinessType"),
  profEmail: document.getElementById("profEmail"),
  profPhone: document.getElementById("profPhone")
};

// ============================================================================
// UTILITY HELPERS
// ============================================================================
function renderIcons() {
  createIcons({ icons });
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text == null ? "" : String(text);
  return div.innerHTML;
}

function formatINR(amount) {
  const num = Number(amount) || 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0
  }).format(num);
}

function daysUntil(dateStr) {
  if (!dateStr) return 999;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(dateStr + "T00:00:00");
  if (Number.isNaN(target.getTime())) return 999;
  return Math.ceil((target - today) / (1000 * 60 * 60 * 24));
}

function formatNiceDate(dateStr) {
  if (!dateStr) return "No date";
  const dt = new Date(dateStr + "T00:00:00");
  if (Number.isNaN(dt.getTime())) return dateStr;
  return dt.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

let toastTimer = null;
function showToast(message) {
  el.toastBanner.textContent = message;
  el.toastBanner.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toastBanner.classList.add("hidden");
  }, 3400);
}

function showFormAlert(container, message, type = "error") {
  if (!message) {
    container.classList.add("hidden");
    container.textContent = "";
    return;
  }
  container.textContent = message;
  container.className = `form-alert form-alert--${type}`;
}

function animateCounter(element, targetValue, { decimals = 0, prefix = "", suffix = "" } = {}) {
  if (!element) return;
  const duration = 600;
  const start = performance.now();
  const endVal = Number(targetValue) || 0;

  function tick(now) {
    const progress = Math.min((now - start) / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = endVal * eased;

    if (prefix === "₹") {
      element.textContent = formatINR(Math.round(current));
    } else {
      element.textContent = `${prefix}${current.toFixed(decimals)}${suffix}`;
    }

    if (progress < 1) {
      requestAnimationFrame(tick);
    } else if (prefix === "₹") {
      element.textContent = formatINR(endVal);
    } else {
      element.textContent = `${prefix}${endVal.toFixed(decimals)}${suffix}`;
    }
  }

  requestAnimationFrame(tick);
}

// ============================================================================
// STEP 1: THEME & NAVIGATION
// ============================================================================
function initTheme() {
  const savedTheme = localStorage.getItem("complybase_theme") || "dark";
  applyTheme(savedTheme);

  el.themeToggleBtn.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    const next = current === "dark" ? "light" : "dark";
    applyTheme(next);
    localStorage.setItem("complybase_theme", next);
  });
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  const iconEl = document.getElementById("themeIcon");
  if (iconEl) {
    iconEl.setAttribute("data-lucide", theme === "dark" ? "sun" : "moon");
    renderIcons();
  }
}

function switchPage(pageKey) {
  const validPages = [
    "dashboard",
    "scanner",
    "missing",
    "calendar",
    "chatbot",
    "tasks",
    "unusual",
    "profile"
  ];
  const target = validPages.includes(pageKey) ? pageKey : "dashboard";
  state.activePage = target;

  document.querySelectorAll(".page").forEach((section) => {
    section.classList.toggle("is-active", section.id === `page-${target}`);
  });

  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.page === target);
  });

  closeMobileSidebar();
  if (target === "dashboard") {
    renderDashboard();
  }
}

function closeMobileSidebar() {
  el.sidebar.classList.remove("is-open");
  el.sidebarOverlay.classList.add("hidden");
}

function initNavigation() {
  document.querySelectorAll("[data-page]").forEach((btn) => {
    btn.addEventListener("click", () => switchPage(btn.dataset.page));
  });

  document.querySelectorAll("[data-jump]").forEach((btn) => {
    btn.addEventListener("click", () => {
      el.reminderPopover.classList.add("hidden");
      switchPage(btn.dataset.jump);
    });
  });

  el.openSidebarBtn.addEventListener("click", () => {
    el.sidebar.classList.add("is-open");
    el.sidebarOverlay.classList.remove("hidden");
  });

  el.closeSidebarBtn.addEventListener("click", closeMobileSidebar);
  el.sidebarOverlay.addEventListener("click", closeMobileSidebar);

  el.userPill.addEventListener("click", (e) => {
    e.stopPropagation();
    el.reminderPopover.classList.add("hidden");
    const open = el.userDropdown.classList.toggle("hidden");
    el.userPill.setAttribute("aria-expanded", String(!open));
  });

  el.menuProfileBtn.addEventListener("click", () => {
    el.userDropdown.classList.add("hidden");
    switchPage("profile");
  });

  el.bellBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    el.userDropdown.classList.add("hidden");
    const open = el.reminderPopover.classList.toggle("hidden");
    el.bellBtn.setAttribute("aria-expanded", String(!open));
  });

  document.addEventListener("click", () => {
    el.userDropdown.classList.add("hidden");
    el.reminderPopover.classList.add("hidden");
  });

  el.userDropdown.addEventListener("click", (e) => e.stopPropagation());
  el.reminderPopover.addEventListener("click", (e) => e.stopPropagation());

  el.globalSearch.addEventListener("input", (e) => {
    state.searchQuery = e.target.value.trim().toLowerCase();
    renderAllViews();
  });
}

// ============================================================================
// STEP 2 & 3: AUTHENTICATION + GUEST MODE (Anonymous + linkWithCredential)
// ============================================================================
function getFriendlyAuthError(error) {
  const code = error?.code || "";
  switch (code) {
    case "auth/wrong-password":
    case "auth/invalid-credential":
      return "Incorrect email or password. Please check your details and try again.";
    case "auth/user-not-found":
      return "No account found with this email. Click 'Create Account' to sign up first.";
    case "auth/email-already-in-use":
    case "auth/credential-already-in-use":
      return "This email is already linked to an account. Please sign in instead.";
    case "auth/weak-password":
      return "Please choose a stronger password with at least 6 characters.";
    case "auth/invalid-email":
      return "Please enter a valid email address (for example, ramesh@business.in).";
    case "auth/network-request-failed":
      return "Network error. Please check your internet connection and try again.";
    case "auth/too-many-requests":
      return "Too many unsuccessful attempts. Please wait a minute and try again.";
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
      return "Google sign-in popup was closed before finishing. Please try again.";
    case "auth/popup-blocked":
      return "Your browser blocked the Google sign-in popup. Allow popups for localhost and retry.";
    case "auth/operation-not-allowed":
      return "This sign-in method is disabled in Firebase Console. Enable it under Authentication -> Sign-in method.";
    case "auth/unauthorized-domain":
      return "This website address is not authorized in Firebase Console. Add localhost under Authentication -> Settings -> Authorized domains.";
    case "auth/requires-recent-login":
      return "Please log out and log back in before making this security change.";
    case "auth/api-key-not-valid.-please-pass-a-valid-api-key.":
    case "auth/invalid-api-key":
      return "Firebase keys are still placeholders. Paste your Firebase Web App config into js/firebase-config.js.";
    default:
      return error?.message || "Something went wrong. Please try again.";
  }
}

function switchAuthTab(mode) {
  showFormAlert(el.authAlert, "");
  el.signInForm.classList.toggle("hidden", mode !== "signin");
  el.signUpForm.classList.toggle("hidden", mode !== "signup");
  el.forgotForm.classList.toggle("hidden", mode !== "forgot");
  el.socialAuthBlock.classList.toggle("hidden", mode === "forgot");

  el.tabSignIn.classList.toggle("is-active", mode === "signin");
  el.tabSignUp.classList.toggle("is-active", mode === "signup");
  el.tabSignIn.setAttribute("aria-selected", String(mode === "signin"));
  el.tabSignUp.setAttribute("aria-selected", String(mode === "signup"));
}

function openUpgradeModal() {
  showFormAlert(el.upgradeAlert, "");
  document.getElementById("upgradeName").value =
    state.profile.name && state.profile.name !== "Guest" ? state.profile.name : "";
  document.getElementById("upgradeBusiness").value =
    state.profile.businessName && state.profile.businessName !== "Guest Business"
      ? state.profile.businessName
      : "";
  el.upgradeGuestModal.classList.remove("hidden");
  renderIcons();
}

function closeUpgradeModal() {
  el.upgradeGuestModal.classList.add("hidden");
}

function initAuthUI() {
  if (!isFirebaseConfigured()) {
    el.firebaseSetupBanner.classList.remove("hidden");
  }

  el.tabSignIn.addEventListener("click", () => switchAuthTab("signin"));
  el.tabSignUp.addEventListener("click", () => switchAuthTab("signup"));
  el.forgotPasswordBtn.addEventListener("click", () => switchAuthTab("forgot"));
  el.backToSignInBtn.addEventListener("click", () => switchAuthTab("signin"));

  // Toggle password visibility
  document.querySelectorAll(".toggle-pw-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.getElementById(btn.dataset.target);
      if (!input) return;
      input.type = input.type === "password" ? "text" : "password";
    });
  });

  // 1. Email + Password Sign In
  el.signInForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    showFormAlert(el.authAlert, "");
    const email = cleanText(document.getElementById("signInEmail").value, 160);
    const password = document.getElementById("signInPassword").value;

    if (!EMAIL_REGEX.test(email)) {
      showFormAlert(el.authAlert, "Please enter a valid email address (for example, name@business.in).");
      return;
    }
    if (!password) {
      showFormAlert(el.authAlert, "Please enter your password.");
      return;
    }

    // Local preview fallback when Firebase keys are still placeholders
    if (!isFirebaseConfigured()) {
      const uid = `local:${email.toLowerCase()}`;
      const workspaces = readLocalWorkspaces();
      const existing = workspaces[uid];
      if (existing && existing.password && existing.password !== password) {
        showFormAlert(el.authAlert, "Incorrect password for this account. Please try again.");
        return;
      }
      const prefix = email.split("@")[0].replace(/[._-]+/g, " ").trim();
      const prettyName = prefix ? prefix.charAt(0).toUpperCase() + prefix.slice(1) : "Business Owner";
      enterLocalSession({
        uid,
        password,
        profileDefaults: {
          name: prettyName,
          businessName: "My Business",
          email,
          gstin: "",
          phone: "",
          businessType: "Retail / Kirana Shop",
          language: "English",
          isGuest: false
        }
      });
      showToast(`Signed in as ${state.profile.name}`);
      return;
    }

    const submitBtn = document.getElementById("signInSubmitBtn");
    submitBtn.disabled = true;
    try {
      await signInWithEmailAndPassword(auth, email, password);
    } catch (err) {
      showFormAlert(el.authAlert, getFriendlyAuthError(err));
    } finally {
      submitBtn.disabled = false;
    }
  });

  // 2. Email + Password Sign Up (with verification email)
  el.signUpForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    showFormAlert(el.authAlert, "");

    const preferredName = cleanText(el.nameAsk.value, 80);
    const businessName = cleanText(document.getElementById("signUpBusiness").value, 120);
    const email = cleanText(document.getElementById("signUpEmail").value, 160);
    const password = document.getElementById("signUpPassword").value;

    if (!preferredName || !businessName) {
      showFormAlert(el.authAlert, "Please enter your preferred name and business name.");
      return;
    }
    if (!EMAIL_REGEX.test(email)) {
      showFormAlert(el.authAlert, "Please enter a valid email address.");
      return;
    }
    if (password.length < 6) {
      showFormAlert(el.authAlert, "Password must be at least 6 characters long.");
      return;
    }

    const newProfile = {
      name: preferredName,
      businessName,
      email,
      gstin: "",
      phone: "",
      businessType: "Retail / Kirana Shop",
      language: "English",
      isGuest: false,
      createdAtMs: Date.now()
    };

    if (!isFirebaseConfigured()) {
      const uid = `local:${email.toLowerCase()}`;
      if (readLocalWorkspaces()[uid]) {
        showFormAlert(el.authAlert, "This email is already registered locally. Please sign in.");
        return;
      }
      enterLocalSession({ uid, password, profileDefaults: newProfile });
      showToast(`Welcome, ${preferredName}!`);
      return;
    }

    const submitBtn = document.getElementById("signUpSubmitBtn");
    submitBtn.disabled = true;
    state.pendingSignUpProfile = newProfile;
    try {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      await updateProfile(cred.user, { displayName: preferredName });
      await sendEmailVerification(cred.user);
      showToast("Account created! Please verify your email using the link sent to your inbox.");
    } catch (err) {
      state.pendingSignUpProfile = null;
      showFormAlert(el.authAlert, getFriendlyAuthError(err));
    } finally {
      submitBtn.disabled = false;
    }
  });

  // 3. Forgot Password (Firebase reset email)
  el.forgotForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    showFormAlert(el.authAlert, "");
    const email = cleanText(document.getElementById("forgotEmail").value, 160);
    if (!EMAIL_REGEX.test(email)) {
      showFormAlert(el.authAlert, "Please enter a valid email address first.");
      return;
    }

    if (!isFirebaseConfigured()) {
      showFormAlert(
        el.authAlert,
        "Password reset emails require Firebase keys in js/firebase-config.js."
      );
      return;
    }

    const submitBtn = document.getElementById("forgotSubmitBtn");
    submitBtn.disabled = true;
    try {
      await sendPasswordResetEmail(auth, email);
      showFormAlert(
        el.authAlert,
        "Password reset link sent! Please check your inbox (and spam folder).",
        "success"
      );
    } catch (err) {
      showFormAlert(el.authAlert, getFriendlyAuthError(err));
    } finally {
      submitBtn.disabled = false;
    }
  });

  // 4. Continue with Google
  el.googleSignInBtn.addEventListener("click", async () => {
    showFormAlert(el.authAlert, "");
    if (!isFirebaseConfigured()) {
      showFormAlert(
        el.authAlert,
        "Google Sign-In requires Firebase keys in js/firebase-config.js. Use Continue as Guest or Email Sign In right now."
      );
      return;
    }

    el.googleSignInBtn.disabled = true;
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      showFormAlert(el.authAlert, getFriendlyAuthError(err));
    } finally {
      el.googleSignInBtn.disabled = false;
    }
  });

  // 5. Continue as Guest (Firebase Anonymous Authentication when configured)
  el.guestSignInBtn.addEventListener("click", async () => {
    showFormAlert(el.authAlert, "");
    const guestProfile = {
      name: "Guest",
      businessName: "Guest Business",
      email: "",
      gstin: "",
      phone: "",
      businessType: "Retail / Kirana Shop",
      language: "English",
      isGuest: true,
      createdAtMs: Date.now()
    };

    if (!isFirebaseConfigured()) {
      enterLocalSession({ uid: "guest", profileDefaults: guestProfile });
      showToast("Signed in as Guest (Local Preview)");
      return;
    }

    el.guestSignInBtn.disabled = true;
    state.pendingSignUpProfile = guestProfile;
    try {
      await signInAnonymously(auth);
      showToast("Signed in as Guest");
    } catch (err) {
      state.pendingSignUpProfile = null;
      showFormAlert(el.authAlert, getFriendlyAuthError(err));
    } finally {
      el.guestSignInBtn.disabled = false;
    }
  });

  // 6. Email Verification Banner actions
  el.resendVerifyBtn.addEventListener("click", async () => {
    if (!auth.currentUser) return;
    el.resendVerifyBtn.disabled = true;
    try {
      await sendEmailVerification(auth.currentUser);
      showToast(`Verification link resent to ${auth.currentUser.email}`);
    } catch (err) {
      showToast(getFriendlyAuthError(err));
    } finally {
      el.resendVerifyBtn.disabled = false;
    }
  });

  el.refreshVerifyBtn.addEventListener("click", async () => {
    if (!auth.currentUser) return;
    await auth.currentUser.reload();
    syncProfileToUI();
    showToast(
      auth.currentUser.emailVerified
        ? "Email verified! Thank you."
        : "Not verified yet — please click the link in your inbox."
    );
  });

  // 7. Upgrade Guest Account Modal (linkWithCredential & linkWithPopup)
  el.openUpgradeModalBtn.addEventListener("click", openUpgradeModal);
  el.closeUpgradeModalBtn.addEventListener("click", closeUpgradeModal);

  el.upgradeGuestForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    showFormAlert(el.upgradeAlert, "");

    const name = cleanText(document.getElementById("upgradeName").value, 80);
    const businessName = cleanText(document.getElementById("upgradeBusiness").value, 120);
    const email = cleanText(document.getElementById("upgradeEmail").value, 160);
    const password = document.getElementById("upgradePassword").value;

    if (!name || !businessName) {
      showFormAlert(el.upgradeAlert, "Please enter your preferred name and business name.");
      return;
    }
    if (!EMAIL_REGEX.test(email)) {
      showFormAlert(el.upgradeAlert, "Please enter a valid email address.");
      return;
    }
    if (password.length < 6) {
      showFormAlert(el.upgradeAlert, "Password must be at least 6 characters long.");
      return;
    }

    // Local preview upgrade
    if (isLocalMode()) {
      const oldUid = state.user.uid;
      const newUid = `local:${email.toLowerCase()}`;
      const workspaces = readLocalWorkspaces();
      const currentData = workspaces[oldUid] || createStarterWorkspaceState(state.profile);
      delete workspaces[oldUid];
      state.profile = { ...state.profile, name, businessName, email, isGuest: false };
      workspaces[newUid] = { ...currentData, password, profile: state.profile };
      writeLocalWorkspaces(workspaces);
      state.user = { uid: newUid, email, isAnonymous: false, emailVerified: true };
      localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify({ uid: newUid }));
      closeUpgradeModal();
      syncProfileToUI();
      showToast("Guest data saved to your new account!");
      return;
    }

    if (!auth.currentUser) return;
    const submitBtn = document.getElementById("upgradeSubmitBtn");
    submitBtn.disabled = true;
    try {
      const credential = EmailAuthProvider.credential(email, password);
      const linked = await linkWithCredential(auth.currentUser, credential);
      await updateProfile(linked.user, { displayName: name });
      await sendEmailVerification(linked.user);

      state.profile = { ...state.profile, name, businessName, email, isGuest: false };
      await setDoc(
        doc(db, "users", linked.user.uid),
        { name, businessName, email, isGuest: false, updatedAt: serverTimestamp() },
        { merge: true }
      );
      closeUpgradeModal();
      syncProfileToUI();
      showToast("Account linked! All guest data was kept. Please verify your email.");
    } catch (err) {
      if (err?.code === "auth/credential-already-in-use") {
        // Safe one-time migration: snapshot guest data, sign in to existing email uid, and copy non-duplicate data
        const guestSnapshot = {
          documents: state.documents.filter((d) => d.source === "scan"),
          deadlines: state.deadlines,
          tasks: state.tasks
        };
        try {
          const signedIn = await signInWithEmailAndPassword(auth, email, password);
          await migrateGuestSnapshotToUid(signedIn.user.uid, guestSnapshot);
          closeUpgradeModal();
          showToast("Signed into your existing account and migrated guest scans!");
          return;
        } catch (signInErr) {
          showFormAlert(el.upgradeAlert, getFriendlyAuthError(signInErr));
          return;
        }
      }
      showFormAlert(el.upgradeAlert, getFriendlyAuthError(err));
    } finally {
      submitBtn.disabled = false;
    }
  });

  el.upgradeGoogleBtn.addEventListener("click", async () => {
    showFormAlert(el.upgradeAlert, "");
    if (!isFirebaseConfigured() || !auth.currentUser) {
      showFormAlert(el.upgradeAlert, "Google linking requires Firebase keys in js/firebase-config.js.");
      return;
    }
    el.upgradeGoogleBtn.disabled = true;
    try {
      const result = await linkWithPopup(auth.currentUser, googleProvider);
      const linkedUser = result.user;
      const firstName = cleanText((linkedUser.displayName || state.profile.name || "User").split(" ")[0], 80);
      state.profile = {
        ...state.profile,
        name: firstName,
        email: linkedUser.email || state.profile.email,
        isGuest: false
      };
      await setDoc(
        doc(db, "users", linkedUser.uid),
        {
          name: state.profile.name,
          email: state.profile.email,
          isGuest: false,
          updatedAt: serverTimestamp()
        },
        { merge: true }
      );
      closeUpgradeModal();
      syncProfileToUI();
      showToast("Google account linked! All guest data was kept.");
    } catch (err) {
      showFormAlert(el.upgradeAlert, getFriendlyAuthError(err));
    } finally {
      el.upgradeGoogleBtn.disabled = false;
    }
  });

  // 8. Logout
  el.logoutBtn.addEventListener("click", async () => {
    el.userDropdown.classList.add("hidden");
    cleanupRealtimeListeners();
    if (isLocalMode()) {
      localStorage.removeItem(LOCAL_SESSION_KEY);
      state.user = null;
      state.authMode = "firebase";
      el.appShell.classList.add("hidden");
      el.authGate.classList.remove("hidden");
      renderIcons();
      return;
    }
    await signOut(auth);
  });
}

// ============================================================================
// STEP 4: FIRESTORE SEEDING, LOADING & PROFILE
// ============================================================================
async function seedUserWorkspace(uid, profileData) {
  await setDoc(
    doc(db, "users", uid),
    {
      ...profileData,
      createdAt: serverTimestamp(),
      createdAtMs: profileData.createdAtMs || Date.now(),
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );

  // Seed starter records only if user currently has none
  const [dlSnap, taskSnap, docSnap, unusualSnap] = await Promise.all([
    getDocs(collection(db, "users", uid, "deadlines")),
    getDocs(collection(db, "users", uid, "tasks")),
    getDocs(collection(db, "users", uid, "documents")),
    getDocs(collection(db, "users", uid, "unusualAmounts"))
  ]);

  if (dlSnap.empty) {
    for (const d of STARTER_DEADLINES) {
      await addDoc(collection(db, "users", uid, "deadlines"), {
        ...d,
        createdAt: serverTimestamp()
      });
    }
  }
  if (taskSnap.empty) {
    for (const t of STARTER_TASKS) {
      await addDoc(collection(db, "users", uid, "tasks"), {
        ...t,
        createdAt: serverTimestamp()
      });
    }
  }
  if (docSnap.empty) {
    for (const item of STARTER_DOCUMENTS) {
      await addDoc(collection(db, "users", uid, "documents"), {
        ...item,
        createdAtMs: Date.now(),
        createdAt: serverTimestamp()
      });
    }
  }
  if (unusualSnap.empty) {
    for (const flag of STARTER_UNUSUAL_AMOUNTS) {
      await addDoc(collection(db, "users", uid, "unusualAmounts"), {
        ...flag,
        createdAt: serverTimestamp()
      });
    }
  }
}

let activeUserLoadUid = null;
let activeUserLoadPromise = null;
let realtimeUnsubs = [];
let resolveAuthReady = null;
let authReadyDone = false;
const authReadyPromise = new Promise((resolve) => {
  resolveAuthReady = resolve;
});

function markAuthReady() {
  if (!authReadyDone && resolveAuthReady) {
    authReadyDone = true;
    resolveAuthReady();
  }
}

async function waitForAuthReady() {
  await authReadyPromise;
}

/**
 * Shared auth + fresh ID token helper for BOTH guest (anonymous) and email/Google users.
 * Never blocks unverified email users.
 */
async function getCurrentUserAndToken() {
  await waitForAuthReady();
  if (isLocalMode()) {
    return {
      user: state.user,
      idToken: null,
      uid: state.user?.uid || "guest",
      isAnonymous: Boolean(state.profile.isGuest),
      emailVerified: true
    };
  }
  const user = auth.currentUser || state.user;
  if (!user) {
    return { user: null, idToken: null, uid: null, isAnonymous: false, emailVerified: false };
  }
  let idToken = null;
  try {
    // Force refresh so guest and email users always send a fresh valid ID token
    idToken = await user.getIdToken(true);
  } catch (err) {
    console.warn("[ComplyBase Auth] Forced token refresh failed, trying cached token:", err?.code || err);
    try {
      idToken = await user.getIdToken(false);
    } catch {
      idToken = null;
    }
  }
  return {
    user,
    idToken,
    uid: user.uid,
    isAnonymous: Boolean(user.isAnonymous),
    emailVerified: Boolean(user.emailVerified)
  };
}

function cleanupRealtimeListeners() {
  realtimeUnsubs.forEach((unsub) => {
    try {
      unsub();
    } catch {}
  });
  realtimeUnsubs = [];
  activeUserLoadUid = null;
}

/**
 * One-time safe migration if a guest logs into an existing email UID instead of linking.
 */
async function migrateGuestSnapshotToUid(targetUid, guestSnapshot) {
  if (!targetUid || !guestSnapshot) return;
  try {
    const existingDocsSnap = await getDocs(collection(db, "users", targetUid, "documents"));
    const existingDocKeys = new Set(
      existingDocsSnap.docs.map((d) => `${d.data().billName || ""}|${d.data().amount ?? ""}`)
    );
    for (const item of guestSnapshot.documents || []) {
      const key = `${item.billName || ""}|${item.amount ?? ""}`;
      if (!existingDocKeys.has(key)) {
        const { id, ...cleanItem } = item;
        await addDoc(collection(db, "users", targetUid, "documents"), {
          ...cleanItem,
          createdAt: serverTimestamp()
        });
      }
    }
  } catch (err) {
    console.warn("[ComplyBase Migration] Partial guest migration warning:", err);
  }
}

async function loadUserData(user) {
  if (activeUserLoadUid === user.uid && activeUserLoadPromise) {
    return activeUserLoadPromise;
  }
  cleanupRealtimeListeners();
  activeUserLoadUid = user.uid;

  activeUserLoadPromise = (async () => {
    const uid = user.uid;
    const userRef = doc(db, "users", uid);
    const userSnap = await getDoc(userRef);

    const isExpiredGuest =
      user.isAnonymous &&
      userSnap.exists() &&
      userSnap.data().createdAtMs &&
      Date.now() - userSnap.data().createdAtMs > THIRTY_DAYS_MS;

    if (userSnap.exists() && !isExpiredGuest) {
      const data = userSnap.data();
      state.profile = {
        name:
          data.name ||
          (user.isAnonymous ? "Guest" : (user.displayName || "Business Owner").split(" ")[0]),
        businessName: data.businessName || (user.isAnonymous ? "Guest Business" : "My Business"),
        gstin: data.gstin || "",
        email: data.email || user.email || "",
        phone: data.phone || "",
        businessType: data.businessType || "Retail / Kirana Shop",
        language: data.language || "English",
        isGuest: Boolean(user.isAnonymous || data.isGuest),
        createdAtMs: data.createdAtMs || Date.now()
      };
      state.pendingSignUpProfile = null;
    } else {
      const fallbackName = user.isAnonymous
        ? "Guest"
        : (user.displayName || "Business Owner").split(" ")[0];
      state.profile = state.pendingSignUpProfile
        ? { ...state.pendingSignUpProfile }
        : {
            name: fallbackName,
            businessName: user.isAnonymous ? "Guest Business" : "My Business",
            gstin: "",
            email: user.email || "",
            phone: "",
            businessType: "Retail / Kirana Shop",
            language: "English",
            isGuest: Boolean(user.isAnonymous),
            createdAtMs: Date.now()
          };
      state.pendingSignUpProfile = null;
      await seedUserWorkspace(uid, state.profile);
    }

    // Attach real-time onSnapshot listeners so every page & browser stays in sync
    const onSubError = (label) => (err) => {
      console.warn(`[ComplyBase Firestore] ${label} listener warning:`, err?.code || err?.message);
    };

    realtimeUnsubs.push(
      onSnapshot(
        userRef,
        (snap) => {
          if (!snap.exists()) return;
          const d = snap.data();
          state.profile = {
            ...state.profile,
            name: d.name || state.profile.name,
            businessName: d.businessName || state.profile.businessName,
            gstin: d.gstin ?? state.profile.gstin,
            email: d.email || user.email || state.profile.email,
            phone: d.phone ?? state.profile.phone,
            businessType: d.businessType || state.profile.businessType,
            language: d.language || state.profile.language,
            isGuest: Boolean(user.isAnonymous || d.isGuest)
          };
          syncProfileToUI();
        },
        onSubError("profile")
      ),
      onSnapshot(
        collection(db, "users", uid, "documents"),
        (snap) => {
          const legacyFakeDocs = snap.docs.filter(
            (d) => (d.data().billName || "").toLowerCase() === "complybase.pdf"
          );
          legacyFakeDocs.forEach((d) => {
            deleteDoc(doc(db, "users", uid, "documents", d.id)).catch(() => {});
          });
          state.documents = snap.docs
            .filter((d) => (d.data().billName || "").toLowerCase() !== "complybase.pdf")
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
          renderAllViews();
        },
        onSubError("documents")
      ),
      onSnapshot(
        collection(db, "users", uid, "deadlines"),
        (snap) => {
          state.deadlines = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderAllViews();
        },
        onSubError("deadlines")
      ),
      onSnapshot(
        collection(db, "users", uid, "tasks"),
        (snap) => {
          state.tasks = snap.docs.map((d) => {
            const data = d.data();
            const status = data.status || (data.completed ? "completed" : "pending");
            return { id: d.id, ...data, status };
          });
          renderAllViews();
        },
        onSubError("tasks")
      ),
      onSnapshot(
        collection(db, "users", uid, "unusualAmounts"),
        (snap) => {
          state.unusualAmounts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderAllViews();
        },
        onSubError("unusualAmounts")
      ),
      onSnapshot(
        collection(db, "users", uid, "chats"),
        (snap) => {
          state.chats = snap.docs
            .map((d) => {
              const data = d.data();
              return { id: d.id, ...data, text: data.text ?? data.content ?? "" };
            })
            .sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
          renderChatHistory();
        },
        onSubError("chats")
      )
    );

    syncProfileToUI();
  })();

  try {
    await activeUserLoadPromise;
  } finally {
    activeUserLoadPromise = null;
  }
}

function syncProfileToUI() {
  const isGuest = Boolean(state.profile.isGuest || state.user?.isAnonymous);
  const preferredName = isGuest
    ? "Guest"
    : cleanText(state.profile.name || "User", 80) || "User";
  const businessName = cleanText(state.profile.businessName || "My Business", 120);

  // Required #helloName + Dashboard inline greeting
  el.helloName.textContent = `Hello ${preferredName}!`;
  document.querySelectorAll(".js-hello-inline").forEach((node) => {
    node.textContent = `Hello ${preferredName}!`;
  });

  // Top-right #userPill and dropdown
  const initials = preferredName
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("");
  el.userAvatar.textContent = initials || "CB";
  el.userPillName.textContent = preferredName;
  el.userPillBusiness.textContent = isGuest ? "Guest Mode" : businessName;
  el.dropdownUserName.textContent = preferredName;
  el.dropdownUserEmail.textContent = isGuest
    ? "Temporary guest session"
    : state.profile.email || state.user?.email || "";

  // Guest Banner & Email Verification Banner
  el.guestBanner.classList.toggle("hidden", !isGuest);
  const needsEmailVerify =
    !isLocalMode() &&
    !isGuest &&
    Boolean(auth.currentUser?.email) &&
    !auth.currentUser?.emailVerified;
  el.verifyEmailBanner.classList.toggle("hidden", !needsEmailVerify);
  if (needsEmailVerify) {
    el.verifyEmailText.textContent = `Please verify your email (${auth.currentUser.email}). Check your inbox for the verification link.`;
  }

  // Language dropdown
  el.languageSelect.value = state.profile.language || "English";
  el.chatLangTag.textContent = `Replying in ${el.languageSelect.value}`;

  // Populate #profileForm inputs
  el.profName.value = state.profile.name || "";
  el.profBusiness.value = state.profile.businessName || "";
  el.profGstin.value = state.profile.gstin || "";
  el.profBusinessType.value = state.profile.businessType || "Retail / Kirana Shop";
  el.profEmail.value = state.profile.email || "";
  el.profPhone.value = state.profile.phone || "";
}

function initProfileAndLanguage() {
  el.languageSelect.addEventListener("change", async () => {
    const lang = el.languageSelect.value;
    state.profile.language = lang;
    el.chatLangTag.textContent = `Replying in ${lang}`;
    showToast(`Assistant language set to ${lang}`);

    if (!state.user) return;
    if (isLocalMode()) {
      saveLocalWorkspace();
      return;
    }
    try {
      await updateDoc(doc(db, "users", state.user.uid), {
        language: lang,
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      console.warn("Could not save language preference:", err);
    }
  });

  el.profileForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.user) return;
    showFormAlert(el.profileAlert, "");

    const name = cleanText(el.profName.value, 80);
    const businessName = cleanText(el.profBusiness.value, 120);
    const gstin = cleanText(el.profGstin.value, 15).toUpperCase();
    const email = cleanText(el.profEmail.value, 160);
    const phone = cleanText(el.profPhone.value, 24);
    const businessType = el.profBusinessType.value;

    if (!name || !businessName) {
      showFormAlert(el.profileAlert, "Preferred name and business name cannot be empty.");
      return;
    }
    if (gstin && !/^[0-9A-Z]{15}$/.test(gstin)) {
      showFormAlert(el.profileAlert, "GSTIN must be 15 letters/numbers (or leave blank).");
      return;
    }
    if (email && !EMAIL_REGEX.test(email)) {
      showFormAlert(el.profileAlert, "Please enter a valid email address.");
      return;
    }

    const updatedProfile = {
      ...state.profile,
      name,
      businessName,
      gstin,
      businessType,
      email,
      phone,
      language: state.profile.language || "English"
    };

    const saveBtn = document.getElementById("saveProfileBtn");
    saveBtn.disabled = true;
    try {
      if (isLocalMode()) {
        state.profile = updatedProfile;
        saveLocalWorkspace();
      } else {
        await setDoc(
          doc(db, "users", state.user.uid),
          { ...updatedProfile, updatedAt: serverTimestamp() },
          { merge: true }
        );
        state.profile = updatedProfile;
      }
      syncProfileToUI();
      showFormAlert(el.profileAlert, "Profile saved!", "success");
      showToast("Profile saved");
    } catch (err) {
      console.error(err);
      showFormAlert(el.profileAlert, "Failed to save profile. Please check Firestore rules.");
    } finally {
      saveBtn.disabled = false;
    }
  });
}

// ============================================================================
// STEP 5: ALL PAGES (Real Firestore Data + Friendly Empty States)
// ============================================================================
function renderAllViews() {
  updateBadgesAndNotifications();
  renderDashboard();
  renderScannedBillsHistory();
  renderMissingDocs();
  renderDeadlines();
  renderTasks();
  renderUnusualAmounts();
  renderChatHistory();
  renderIcons();
}

function updateBadgesAndNotifications() {
  const missingOpen = state.documents.filter(
    (d) => d.status === "missing" || d.status === "incomplete"
  ).length;
  const pendingTasks = state.tasks.filter((t) => t.status !== "completed").length;
  const unusualOpen = state.unusualAmounts.filter((u) => !u.resolved).length;
  const activeReminders = state.deadlines.filter((d) => !d.done && d.reminderEnabled);

  document.getElementById("navMissingCount").textContent = String(missingOpen);
  document.getElementById("navPendingCount").textContent = String(pendingTasks);
  document.getElementById("navUnusualCount").textContent = String(unusualOpen);
  document.getElementById("navReminderCount").textContent = String(activeReminders.length);

  if (activeReminders.length > 0) {
    el.reminderBadge.textContent = String(activeReminders.length);
    el.reminderBadge.classList.remove("hidden");
  } else {
    el.reminderBadge.classList.add("hidden");
  }

  if (activeReminders.length === 0) {
    el.reminderPopoverList.innerHTML = `
      <div class="popover-item">
        <strong>No active reminders yet</strong>
        <span>Turn on reminders in Deadline Calendar for 3-day &amp; 1-day alerts.</span>
      </div>`;
  } else {
    el.reminderPopoverList.innerHTML = activeReminders
      .map((rem) => {
        const dLeft = daysUntil(rem.date);
        const timing =
          dLeft >= 0 ? `Due in ${dLeft} day${dLeft === 1 ? "" : "s"}` : "Due date passed";
        return `
          <div class="popover-item">
            <strong>${escapeHtml(rem.title)}</strong>
            <span>${escapeHtml(formatNiceDate(rem.date))} • ${escapeHtml(timing)} (3d &amp; 1d ON)</span>
          </div>`;
      })
      .join("");
  }
}

// --- DASHBOARD (Real Firestore Aggregates) ---
function renderDashboard() {
  const completeBills = state.documents.filter((d) => d.status === "complete");
  const missingOpen = state.documents.filter(
    (d) => d.status === "missing" || d.status === "incomplete"
  ).length;
  const pendingTasks = state.tasks.filter((t) => t.status !== "completed").length;
  const completedTasks = state.tasks.filter((t) => t.status === "completed").length;
  const totalTasks = state.tasks.length || 1;
  const unusualOpen = state.unusualAmounts.filter((u) => !u.resolved).length;
  const activeReminders = state.deadlines.filter((d) => !d.done && d.reminderEnabled);

  const totalItc = completeBills.reduce((sum, b) => sum + (Number(b.gstAmount) || 0), 0);
  const totalTax = completeBills.reduce(
    (sum, b) => sum + (Number(b.gstAmount) || Number(b.taxAmount) || 0),
    0
  );

  const penaltyPoints = Math.min(80, missingOpen * 7 + unusualOpen * 9 + pendingTasks * 5);
  const riskScore = Number(Math.max(4.5, penaltyPoints).toFixed(1));
  const complianceScore = Number(Math.max(20, 100 - riskScore).toFixed(1));

  animateCounter(el.dashRiskValue, riskScore, { decimals: 1, suffix: "%" });
  animateCounter(el.dashPendingValue, pendingTasks);
  animateCounter(el.dashBillsValue, completeBills.length);
  animateCounter(el.dashScoreValue, complianceScore, { decimals: 1, suffix: "%" });

  el.dashRiskSub.textContent = riskScore > 25 ? "Needs Attention" : "Low Risk";
  el.dashScoreSub.textContent = complianceScore >= 75 ? "On-Track Standing" : "Review Open Items";

  const upcomingDeadlines = state.deadlines
    .filter((d) => !d.done)
    .map((d) => ({ ...d, left: daysUntil(d.date) }))
    .filter((d) => d.left >= 0)
    .sort((a, b) => a.left - b.left);

  const nextDue = upcomingDeadlines[0];
  el.dashNextDueValue.textContent = nextDue ? `${nextDue.left} days` : "All clear";

  animateCounter(el.dashItcValue, totalItc, { prefix: "₹" });
  animateCounter(el.dashCompletedValue, completedTasks);

  // Capsule bars
  const billsPct = Math.min(95, Math.max(24, completeBills.length * 16 + 24));
  const donePct = Math.min(95, Math.max(20, Math.round((completedTasks / totalTasks) * 100)));
  const alertsPct = Math.min(95, Math.max(20, (missingOpen + unusualOpen) * 14));

  el.capBar1.style.height = `${billsPct}%`;
  el.capBar2.style.height = `${donePct}%`;
  el.capBar3.style.height = `${alertsPct}%`;

  el.statMissingCount.textContent = String(missingOpen);
  el.statUnusualCount.textContent = String(unusualOpen);
  el.statVerifiedCount.textContent = String(completedTasks + completeBills.length);

  // Deadline Watchlist
  el.dashReminderTotal.textContent = `${activeReminders.length} active`;
  const watchlistItems = upcomingDeadlines.slice(0, 3);
  if (watchlistItems.length === 0) {
    el.dashWatchlist.innerHTML = `
      <div class="empty-state">
        <i data-lucide="calendar-check"></i>
        <p>No upcoming deadlines. Add one in Deadline Calendar.</p>
      </div>`;
  } else {
    el.dashWatchlist.innerHTML = watchlistItems
      .map((item) => {
        const badgeClass =
          item.type === "TDS" ? "badge-pill-amber" : "badge-pill-blue";
        return `
          <div class="watchlist-item">
            <div class="watchlist-item-left">
              <span class="${badgeClass}">${escapeHtml(item.type || "GST")}</span>
              <div>
                <strong>${escapeHtml(item.title)}</strong>
                <span class="watchlist-sub">Due ${escapeHtml(formatNiceDate(item.date))} • ${
          item.reminderEnabled ? "3d & 1d alerts ON" : "Alerts off"
        }</span>
              </div>
            </div>
            <strong>${item.left}d left</strong>
          </div>`;
      })
      .join("");
  }

  el.dashTotalTaxValue.textContent = formatINR(totalTax);
  el.dashActiveRemValue.textContent = String(activeReminders.length);
  el.dashCompletionRate.textContent = `${Math.round((completedTasks / totalTasks) * 100)}%`;

  // Recent Activity Feed
  const activities = [];
  completeBills.slice(0, 2).forEach((b) => {
    activities.push({
      icon: "receipt",
      text: `Uploaded ${b.billName} (${b.vendor || "Vendor"}) — ${formatINR(b.amount)}`,
      time: b.month || "Recent"
    });
  });
  activeReminders.slice(0, 2).forEach((r) => {
    activities.push({
      icon: "bell-ring",
      text: `Reminder active for ${r.title}`,
      time: formatNiceDate(r.date)
    });
  });
  if (activities.length === 0) {
    activities.push({
      icon: "sparkles",
      text: "Welcome to ComplyBase! Scan a bill or ask our AI assistant to get started.",
      time: "Today"
    });
  }

  el.recentActivityList.innerHTML = activities
    .map(
      (act) => `
      <li class="activity-item">
        <div class="activity-item-left">
          <span class="stats-dot-icon stats-dot-icon--blue"><i data-lucide="${act.icon}"></i></span>
          <span>${escapeHtml(act.text)}</span>
        </div>
        <span class="activity-time">${escapeHtml(act.time)}</span>
      </li>`
    )
    .join("");
}

function initDashboardControls() {
  el.refreshDashBtn.addEventListener("click", () => {
    el.lastUpdatedLabel.textContent = `Updated ${new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit"
    })}`;
    renderDashboard();
    renderIcons();
    showToast("Dashboard refreshed");
  });

  el.dashPeriodSelect.addEventListener("change", () => {
    renderDashboard();
    renderIcons();
  });
}

// --- BILL SCANNER (Real POST /scan-document + Sample Preview) ---
const MAX_SCAN_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_SCAN_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".pdf"];
const ALLOWED_SCAN_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "application/pdf"
]);

let pendingSampleRecord = null;
let lastFailedScanFile = null;

function isAllowedScanFile(file) {
  const mime = (file?.type || "").toLowerCase();
  const name = (file?.name || "").toLowerCase();
  const hasValidExt = ALLOWED_SCAN_EXTENSIONS.some((ext) => name.endsWith(ext));
  return ALLOWED_SCAN_MIME_TYPES.has(mime) || hasValidExt;
}

function deriveMonthLabel(dateStr) {
  if (dateStr) {
    const dt = new Date(dateStr + "T00:00:00");
    if (!Number.isNaN(dt.getTime())) {
      return dt.toLocaleDateString("en-IN", { month: "short", year: "numeric" });
    }
  }
  return new Date().toLocaleDateString("en-IN", { month: "short", year: "numeric" });
}

function setSaveStatus(text, tone = "blue") {
  if (!text) {
    el.scanSaveStatus.classList.add("hidden");
    return;
  }
  el.scanSaveStatus.textContent = text;
  el.scanSaveStatus.className = `badge-pill-${tone}`;
}

function setScannerState({ loading = false, error = "", fileName = "", showRetry = false }) {
  if (fileName) {
    el.scanResultFileName.textContent = fileName;
  }
  el.scanLoadingState.classList.toggle("hidden", !loading);
  el.scanRetryBtn.classList.toggle("hidden", !showRetry);
  if (loading) {
    el.scanResultEmpty.classList.add("hidden");
    el.scanResultCard.classList.add("hidden");
    el.scanModeBadge.classList.add("hidden");
    setSaveStatus("");
    showFormAlert(el.scanErrorAlert, "");
  } else if (error) {
    el.scanResultEmpty.classList.add("hidden");
    el.scanResultCard.classList.add("hidden");
    el.scanModeBadge.classList.add("hidden");
    setSaveStatus("");
    showFormAlert(el.scanErrorAlert, error, "error");
  } else {
    showFormAlert(el.scanErrorAlert, "");
  }
  el.billFileInput.disabled = loading;
  el.demoScanBtn.disabled = loading;
}

function formatTaxBreakdown(gstAmount, tdsAmount) {
  const parts = [];
  if (gstAmount != null) parts.push(`GST: ${formatINR(gstAmount)}`);
  if (tdsAmount != null) parts.push(`TDS: ${formatINR(tdsAmount)}`);
  return parts.length > 0 ? parts.join(" • ") : "Not found";
}

function renderScanSummary(record, { isSample = false } = {}) {
  el.scanResultFileName.textContent = record.billName || "Uploaded document";
  el.scanResultEmpty.classList.add("hidden");
  el.scanLoadingState.classList.add("hidden");
  el.scanRetryBtn.classList.add("hidden");
  showFormAlert(el.scanErrorAlert, "");
  el.scanResultCard.classList.remove("hidden");

  if (isSample) {
    el.scanModeBadge.textContent = "Sample data";
    el.scanModeBadge.classList.remove("hidden");
    el.saveSampleBtn.classList.remove("hidden");
    setSaveStatus("");
  } else {
    el.scanModeBadge.classList.add("hidden");
    el.saveSampleBtn.classList.add("hidden");
  }

  el.scanDocType.textContent = record.docType || "Not found";
  el.scanVendor.textContent = record.vendor || "Not found";
  el.scanTotalAmount.textContent =
    record.amount != null ? formatINR(record.amount) : "Not found";
  el.scanTaxAmount.textContent = formatTaxBreakdown(record.gstAmount, record.tdsAmount);
  el.scanGstin.textContent = record.gstin || "Not found";

  const hasInv = Boolean(record.invoiceDate);
  const hasDue = Boolean(record.dueDate);
  if (hasInv && hasDue) {
    el.scanDates.textContent = `${formatNiceDate(record.invoiceDate)} → Due ${formatNiceDate(
      record.dueDate
    )}`;
  } else if (hasInv) {
    el.scanDates.textContent = `Date: ${formatNiceDate(record.invoiceDate)}`;
  } else if (hasDue) {
    el.scanDates.textContent = `Due: ${formatNiceDate(record.dueDate)}`;
  } else {
    el.scanDates.textContent = "Not found";
  }

  if (record.summary) {
    el.scanPlainSummaryText.textContent = record.summary;
    el.scanPlainSummaryBox.classList.remove("hidden");
  } else {
    el.scanPlainSummaryBox.classList.add("hidden");
  }

  el.scanActionText.textContent = record.action || "Not found";
}

async function autoCreateDeadlineAndTasks(uid, docRecord) {
  // 1. Auto-create deadline if dueDate is found (skip duplicates)
  if (docRecord.dueDate) {
    const dlTitle = `Pay ${docRecord.vendor || docRecord.billName}`;
    const alreadyExists = state.deadlines.some(
      (d) => (d.title || "").toLowerCase() === dlTitle.toLowerCase() && d.date === docRecord.dueDate
    );
    if (!alreadyExists) {
      const dlType = docRecord.tdsAmount && !docRecord.gstAmount ? "TDS" : "GST";
      const dlPayload = {
        title: dlTitle,
        date: docRecord.dueDate,
        type: dlType,
        done: false,
        reminderEnabled: true,
        plainDesc: `Auto-added from scanned bill (${docRecord.billName}).`
      };
      if (isLocalMode()) {
        state.deadlines.push({ id: `dl-${Date.now()}`, ...dlPayload });
      } else {
        await addDoc(collection(db, "users", uid, "deadlines"), {
          ...dlPayload,
          createdAt: serverTimestamp()
        });
      }
    }
  }

  // 2. Auto-create pending task if key info is missing (skip duplicates)
  if (docRecord.status === "incomplete") {
    const taskTitle = `Review missing info on ${docRecord.billName}`;
    const taskExists = state.tasks.some(
      (t) => (t.title || "").toLowerCase() === taskTitle.toLowerCase()
    );
    if (!taskExists) {
      const taskPayload = {
        title: taskTitle,
        status: "pending",
        dueDate: docRecord.dueDate || ""
      };
      if (isLocalMode()) {
        state.tasks.unshift({ id: `task-${Date.now()}`, ...taskPayload });
      } else {
        await addDoc(collection(db, "users", uid, "tasks"), {
          ...taskPayload,
          createdAt: serverTimestamp()
        });
      }
    }
  }
}

async function saveScannedDocumentToAccount(record, { source = "scan" } = {}) {
  const { uid } = await getCurrentUserAndToken();
  if (!uid) {
    setSaveStatus("Failed: not signed in", "danger");
    return;
  }

  setSaveStatus("Saving...", "amber");

  const isMissingCoreInfo =
    record.amount == null || (!record.gstin && record.tdsAmount == null) || !record.invoiceDate;

  const docRecord = {
    billName: cleanText(record.billName || "Uploaded Bill", 160),
    vendor: record.vendor ? cleanText(record.vendor, 140) : null,
    amount: record.amount != null ? Number(record.amount) : null,
    gstAmount: record.gstAmount != null ? Number(record.gstAmount) : null,
    tdsAmount: record.tdsAmount != null ? Number(record.tdsAmount) : null,
    gstin: record.gstin || null,
    invoiceDate: record.invoiceDate || null,
    dueDate: record.dueDate || null,
    month: record.month || deriveMonthLabel(record.invoiceDate),
    status: isMissingCoreInfo ? "incomplete" : "complete",
    docType: record.docType || null,
    summary: record.summary || null,
    action: record.action || null,
    source,
    createdAtMs: Date.now()
  };

  if (isLocalMode()) {
    state.documents.unshift({ id: `doc-${Date.now()}`, ...docRecord });
    await autoCreateDeadlineAndTasks(uid, docRecord);
    saveLocalWorkspace();
    renderAllViews();
    setSaveStatus("Saved", "green");
    showToast("Document saved to Bill History!");
    console.info("[ComplyBase Scan] Local save ok:", { uid, billName: docRecord.billName });
    return;
  }

  try {
    const ref = await addDoc(collection(db, "users", uid, "documents"), {
      ...docRecord,
      createdAt: serverTimestamp()
    });
    await autoCreateDeadlineAndTasks(uid, docRecord);
    setSaveStatus("Saved", "green");
    showToast("Bill saved to Firestore!");
    console.info("[ComplyBase Scan] Firestore save ok:", { uid, docId: ref.id });
  } catch (err) {
    console.error("[ComplyBase Scan] Firestore save failed:", err?.code, err?.message);
    setSaveStatus(`Failed: ${err?.code || "permission/offline"}`, "danger");
    showToast(`Save failed: ${err?.message || "Check Firestore rules or connection."}`);
  }
}

async function handleRealFileScan(file) {
  if (!file) return;
  pendingSampleRecord = null;
  lastFailedScanFile = null;

  if (!isAllowedScanFile(file)) {
    setScannerState({
      loading: false,
      fileName: file.name,
      error: "Unsupported file type (400). Please upload a JPG, PNG, WEBP image or PDF file."
    });
    return;
  }

  if (file.size === 0) {
    setScannerState({
      loading: false,
      fileName: file.name,
      error: "File problem (400): This file is empty. Please choose a readable invoice or PDF."
    });
    return;
  }

  if (file.size > MAX_SCAN_FILE_BYTES) {
    setScannerState({
      loading: false,
      fileName: file.name,
      error: "File problem (400): File is too large. Please upload a file smaller than 5 MB."
    });
    return;
  }

  setScannerState({ loading: true, fileName: file.name });

  const authInfo = await getCurrentUserAndToken();
  if (!authInfo.uid) {
    setScannerState({
      loading: false,
      fileName: file.name,
      error: "Please sign in (or click Continue as Guest) before scanning documents."
    });
    return;
  }

  const requestUrl = `${API_BASE_URL}/scan-document`;
  console.info("[ComplyBase Scan] Request starting:", {
    uid: authInfo.uid,
    isAnonymous: authInfo.isAnonymous,
    emailVerified: authInfo.emailVerified,
    hasIdToken: Boolean(authInfo.idToken),
    requestUrl,
    fileName: file.name,
    fileSize: file.size
  });

  let response;
  try {
    const formData = new FormData();
    formData.append("file", file);

    const headers = {};
    if (authInfo.idToken) {
      headers.Authorization = `Bearer ${authInfo.idToken}`;
    }

    response = await fetch(requestUrl, {
      method: "POST",
      headers,
      body: formData
    });
  } catch (netErr) {
    console.warn("[ComplyBase Scan] Network error:", netErr);
    lastFailedScanFile = file;
    setScannerState({
      loading: false,
      fileName: file.name,
      showRetry: true,
      error: `Network error: could not reach ${API_BASE_URL}. Make sure FastAPI is running (python -m uvicorn main:app --app-dir backend --port 8000) and click Retry.`
    });
    return;
  }

  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }

  console.info("[ComplyBase Scan] Response received:", {
    requestUrl,
    responseStatus: response.status,
    responseBody: payload
  });

  if (!response.ok) {
    lastFailedScanFile = response.status !== 400 && response.status !== 422 ? file : null;
    const detail = payload.detail || payload.message || "";
    let friendlyMsg = detail || "Could not read this document. Please try again.";

    if (response.status === 401) {
      friendlyMsg = `Authentication error (401): ${detail || "Session expired. Please sign out and sign in again."}`;
    } else if (response.status === 403) {
      friendlyMsg = `Access denied (403): ${detail || "Not permitted to scan with this account."}`;
    } else if (response.status === 400) {
      friendlyMsg = `File problem (400): ${detail || "Invalid file format or size."}`;
    } else if (response.status === 422) {
      friendlyMsg = detail || "This doesn't look like an invoice, bill or challan.";
    } else if (response.status >= 500) {
      await checkBackendHealth();
      if (state.backendOnline && !state.geminiConfigured) {
        friendlyMsg = "AI scanner is not configured yet. Add GEMINI_API_KEY in backend/.env.";
      } else {
        friendlyMsg = `AI scanner error (${response.status}): ${detail || "Please retry in a moment."}`;
      }
    }

    setScannerState({
      loading: false,
      fileName: file.name,
      showRetry: Boolean(lastFailedScanFile),
      error: friendlyMsg
    });
    return;
  }

  if (payload.is_business_document === false) {
    setScannerState({
      loading: false,
      fileName: file.name,
      error: payload.message || "This doesn't look like an invoice, bill or challan."
    });
    return;
  }

  const scannedRecord = {
    billName: cleanText(file.name, 160),
    docType: payload.document_type ?? null,
    vendor: payload.vendor_name ?? null,
    amount: payload.total_amount ?? null,
    gstAmount: payload.gst_amount ?? null,
    tdsAmount: payload.tds_amount ?? null,
    gstin: payload.gstin ?? null,
    invoiceDate: payload.invoice_date ?? null,
    dueDate: payload.due_date ?? null,
    month: deriveMonthLabel(payload.invoice_date),
    summary: payload.plain_summary ?? null,
    action: payload.next_step ?? null
  };

  setScannerState({ loading: false, fileName: file.name });
  renderScanSummary(scannedRecord, { isSample: false });
  await saveScannedDocumentToAccount(scannedRecord, { source: "scan" });
}

function handleSampleScan() {
  lastFailedScanFile = null;
  const sampleRecord = {
    billName: "Sample_GST_Supplier_Invoice.pdf",
    docType: "B2B GST Tax Invoice",
    vendor: "Shree Ganesh Wholesale Mart",
    amount: 29500,
    gstAmount: 4500,
    tdsAmount: null,
    gstin: "29AABCS1429B1Z2",
    invoiceDate: "2026-11-28",
    dueDate: "2026-12-15",
    month: "Nov 2026",
    summary:
      "This is a sample B2B GST purchase invoice for ₹29,500 including ₹4,500 GST. Sample data is shown only for preview and is not saved unless you click Save.",
    action:
      "Confirm the supplier's GSTIN (29AABCS1429B1Z2) appears in GSTR-2B so you claim ₹4,500 GST credit."
  };

  pendingSampleRecord = sampleRecord;
  renderScanSummary(sampleRecord, { isSample: true });
  renderIcons();
}

function renderScannedBillsHistory() {
  const q = state.searchQuery;
  const completeBills = state.documents.filter(
    (d) =>
      (d.source === "scan" || d.status === "complete") &&
      (!q ||
        (d.vendor || "").toLowerCase().includes(q) ||
        (d.billName || "").toLowerCase().includes(q))
  );

  el.billsHistoryCount.textContent = `${completeBills.length} bill${
    completeBills.length === 1 ? "" : "s"
  }`;

  if (completeBills.length === 0) {
    el.scannedBillsList.innerHTML = `
      <div class="empty-state">
        <i data-lucide="inbox"></i>
        <p>No scanned bills yet. Upload a real invoice or PDF above to save it to your account.</p>
      </div>`;
    return;
  }

  el.scannedBillsList.innerHTML = completeBills
    .map(
      (b) => `
      <div class="record-card glass-card">
        <div class="record-card-main">
          <span class="stats-dot-icon stats-dot-icon--blue"><i data-lucide="file-text"></i></span>
          <div>
            <strong class="record-title">${escapeHtml(b.billName || b.vendor || "Uploaded Bill")}</strong>
            <p class="record-desc">${escapeHtml(b.vendor || "Not found")} • ${escapeHtml(
        b.month || "Current"
      )} • GSTIN: ${escapeHtml(b.gstin || "Not found")}</p>
          </div>
        </div>
        <div class="record-card-meta">
          <span class="badge-pill-blue">GST: ${
            b.gstAmount != null ? escapeHtml(formatINR(b.gstAmount)) : "Not found"
          }</span>
          <strong>${b.amount != null ? escapeHtml(formatINR(b.amount)) : "Not found"}</strong>
          <button
            type="button"
            class="btn btn-ghost js-delete-doc"
            data-id="${escapeHtml(b.id)}"
            aria-label="Delete bill"
          >
            <i data-lucide="trash-2"></i>
          </button>
        </div>
      </div>`
    )
    .join("");

  el.scannedBillsList.querySelectorAll(".js-delete-doc").forEach((btn) => {
    btn.addEventListener("click", () => deleteDocumentById(btn.dataset.id));
  });
}

function initScanner() {
  // Works identically for BOTH guest (anonymous) and email/Google users
  el.billFileInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) {
      handleRealFileScan(file);
    }
    e.target.value = "";
  });

  el.dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    el.dropZone.classList.add("is-dragover");
  });

  el.dropZone.addEventListener("dragleave", () => {
    el.dropZone.classList.remove("is-dragover");
  });

  el.dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    el.dropZone.classList.remove("is-dragover");
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      handleRealFileScan(file);
    }
  });

  el.demoScanBtn.addEventListener("click", handleSampleScan);

  el.scanRetryBtn.addEventListener("click", async () => {
    await checkBackendHealth();
    if (lastFailedScanFile) {
      handleRealFileScan(lastFailedScanFile);
    }
  });

  el.saveSampleBtn.addEventListener("click", async () => {
    if (!pendingSampleRecord) return;
    await saveScannedDocumentToAccount(pendingSampleRecord, { source: "sample" });
    el.saveSampleBtn.classList.add("hidden");
    pendingSampleRecord = null;
  });
}

// --- MISSING DOCUMENTS (reads/writes users/{uid}/documents) ---
async function deleteDocumentById(id) {
  if (!state.user) return;
  state.documents = state.documents.filter((d) => d.id !== id);
  if (isLocalMode()) {
    saveLocalWorkspace();
  } else {
    await deleteDoc(doc(db, "users", state.user.uid, "documents", id));
  }
  renderAllViews();
  showToast("Document deleted");
}

function renderMissingDocs() {
  const q = state.searchQuery;
  const items = state.documents.filter(
    (d) =>
      !q ||
      (d.billName || "").toLowerCase().includes(q) ||
      (d.vendor || "").toLowerCase().includes(q) ||
      (d.action || "").toLowerCase().includes(q)
  );

  if (items.length === 0) {
    el.missingDocsList.innerHTML = `
      <div class="glass-card empty-state">
        <i data-lucide="check-circle-2"></i>
        <p>No documents listed yet. Add a required document above or scan a bill.</p>
      </div>`;
    return;
  }

  el.missingDocsList.innerHTML = items
    .map((item) => {
      const isComplete = item.status === "complete";
      const badgeClass = isComplete
        ? "badge-pill-green"
        : item.status === "incomplete"
        ? "badge-pill-amber"
        : "badge-pill-danger";
      const statusLabel =
        item.status === "complete"
          ? "Complete"
          : item.status === "incomplete"
          ? "Incomplete"
          : "Missing";

      return `
        <article class="record-card glass-card">
          <div class="record-card-main">
            <span class="stats-dot-icon ${
              isComplete ? "stats-dot-icon--green" : "stats-dot-icon--amber"
            }">
              <i data-lucide="${isComplete ? "check-circle" : "file-warning"}"></i>
            </span>
            <div>
              <strong class="record-title">${escapeHtml(item.billName)}</strong>
              <p class="record-desc">${escapeHtml(item.vendor || "Supplier")} • ${escapeHtml(
        item.month || "Current"
      )}${item.action ? ` — ${escapeHtml(item.action)}` : ""}</p>
            </div>
          </div>
          <div class="record-card-meta">
            <span class="${badgeClass}">${escapeHtml(statusLabel)}</span>
            ${
              isComplete
                ? ""
                : `<button type="button" class="btn btn-secondary js-complete-doc" data-id="${escapeHtml(
                    item.id
                  )}">Mark Complete</button>`
            }
            <button
              type="button"
              class="btn btn-ghost js-delete-missing-doc"
              data-id="${escapeHtml(item.id)}"
              aria-label="Delete document"
            >
              <i data-lucide="trash-2"></i>
            </button>
          </div>
        </article>`;
    })
    .join("");

  el.missingDocsList.querySelectorAll(".js-complete-doc").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.id;
      const target = state.documents.find((d) => d.id === id);
      if (!target || !state.user) return;
      target.status = "complete";
      if (isLocalMode()) {
        saveLocalWorkspace();
      } else {
        await updateDoc(doc(db, "users", state.user.uid, "documents", id), {
          status: "complete"
        });
      }
      renderAllViews();
      showToast("Document marked as complete");
    });
  });

  el.missingDocsList.querySelectorAll(".js-delete-missing-doc").forEach((btn) => {
    btn.addEventListener("click", () => deleteDocumentById(btn.dataset.id));
  });
}

function initMissingDocsForm() {
  el.addMissingDocForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.user) return;

    const billName = cleanText(el.newDocNameInput.value, 140);
    const vendor = cleanText(el.newDocVendorInput.value, 100) || "Pending Vendor";
    const status = el.newDocStatusSelect.value;

    if (!billName) return;

    const newDoc = {
      billName,
      vendor,
      amount: 0,
      gstAmount: 0,
      month: new Date().toLocaleDateString("en-IN", { month: "short", year: "numeric" }),
      status,
      action: "Upload this bill in Bill Scanner when ready.",
      createdAtMs: Date.now()
    };

    if (isLocalMode()) {
      state.documents.unshift({ id: `doc-${Date.now()}`, ...newDoc });
      saveLocalWorkspace();
    } else {
      const ref = await addDoc(collection(db, "users", state.user.uid, "documents"), {
        ...newDoc,
        createdAt: serverTimestamp()
      });
      state.documents.unshift({ id: ref.id, ...newDoc });
    }

    el.newDocNameInput.value = "";
    el.newDocVendorInput.value = "";
    renderAllViews();
    showToast("Document added");
  });
}

// --- DEADLINE CALENDAR (reads/writes users/{uid}/deadlines) ---
function renderDeadlines() {
  const q = state.searchQuery;
  const items = [...state.deadlines]
    .sort((a, b) => (a.date || "").localeCompare(b.date || ""))
    .filter((d) => {
      const matchesType = state.calendarFilter === "all" || d.type === state.calendarFilter;
      const matchesQuery =
        !q ||
        (d.title || "").toLowerCase().includes(q) ||
        (d.plainDesc || "").toLowerCase().includes(q);
      return matchesType && matchesQuery;
    });

  if (items.length === 0) {
    el.deadlineList.innerHTML = `
      <div class="glass-card empty-state">
        <i data-lucide="calendar"></i>
        <p>No deadlines yet. Add a GST, TDS, or custom deadline above.</p>
      </div>`;
    return;
  }

  el.deadlineList.innerHTML = items
    .map((d) => {
      const left = daysUntil(d.date);
      const badgeClass =
        d.type === "TDS"
          ? "badge-pill-amber"
          : d.type === "other"
          ? "badge-pill-green"
          : "badge-pill-blue";

      return `
        <article class="record-card glass-card">
          <div class="record-card-main">
            <button
              type="button"
              class="task-check-btn ${d.done ? "is-done" : ""} js-toggle-deadline-done"
              data-id="${escapeHtml(d.id)}"
              aria-label="${d.done ? "Mark deadline open" : "Mark deadline done"}"
            >
              ${d.done ? '<i data-lucide="check"></i>' : ""}
            </button>
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <strong class="record-title ${d.done ? "task-title-done" : ""}">${escapeHtml(
        d.title
      )}</strong>
                <span class="${badgeClass}">${escapeHtml(d.type || "GST")}</span>
              </div>
              <p class="record-desc">${escapeHtml(d.plainDesc || "Compliance filing deadline.")}</p>
              <p class="record-desc">
                <strong>Due: ${escapeHtml(formatNiceDate(d.date))}</strong>
                (${left >= 0 ? `${left} days left` : "Past due"}) • Alerts: 3d &amp; 1d before
              </p>
            </div>
          </div>

          <div class="record-card-meta">
            <label class="switch">
              <input
                type="checkbox"
                class="js-reminder-toggle"
                data-id="${escapeHtml(d.id)}"
                ${d.reminderEnabled ? "checked" : ""}
              />
              <span class="switch-track"></span>
              <span>${d.reminderEnabled ? "Reminder ON" : "Remind Me"}</span>
            </label>
            <button
              type="button"
              class="btn btn-ghost js-delete-deadline"
              data-id="${escapeHtml(d.id)}"
              aria-label="Delete deadline"
            >
              <i data-lucide="trash-2"></i>
            </button>
          </div>
        </article>`;
    })
    .join("");

  el.deadlineList.querySelectorAll(".js-reminder-toggle").forEach((checkbox) => {
    checkbox.addEventListener("change", async () => {
      const id = checkbox.dataset.id;
      const item = state.deadlines.find((d) => d.id === id);
      if (!item || !state.user) return;
      item.reminderEnabled = checkbox.checked;
      if (isLocalMode()) {
        saveLocalWorkspace();
      } else {
        await updateDoc(doc(db, "users", state.user.uid, "deadlines", id), {
          reminderEnabled: item.reminderEnabled
        });
      }
      renderAllViews();
      showToast(
        item.reminderEnabled
          ? `Reminder ON for ${item.title} (3d & 1d before)`
          : `Reminder OFF for ${item.title}`
      );
    });
  });

  el.deadlineList.querySelectorAll(".js-toggle-deadline-done").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.id;
      const item = state.deadlines.find((d) => d.id === id);
      if (!item || !state.user) return;
      item.done = !item.done;
      if (isLocalMode()) {
        saveLocalWorkspace();
      } else {
        await updateDoc(doc(db, "users", state.user.uid, "deadlines", id), {
          done: item.done
        });
      }
      renderAllViews();
      showToast(item.done ? "Deadline marked done!" : "Deadline reopened");
    });
  });

  el.deadlineList.querySelectorAll(".js-delete-deadline").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.id;
      if (!state.user) return;
      state.deadlines = state.deadlines.filter((d) => d.id !== id);
      if (isLocalMode()) {
        saveLocalWorkspace();
      } else {
        await deleteDoc(doc(db, "users", state.user.uid, "deadlines", id));
      }
      renderAllViews();
      showToast("Deadline deleted");
    });
  });
}

function initCalendarControls() {
  document.querySelectorAll("[data-cal-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.calendarFilter = btn.dataset.calFilter;
      document
        .querySelectorAll("[data-cal-filter]")
        .forEach((b) => b.classList.toggle("is-active", b === btn));
      renderDeadlines();
      renderIcons();
    });
  });

  el.addDeadlineForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.user) return;

    const title = cleanText(el.newDeadlineTitle.value, 140);
    const type = el.newDeadlineType.value;
    const date = el.newDeadlineDate.value;
    if (!title || !date) return;

    const newDeadline = {
      title,
      type,
      date,
      done: false,
      reminderEnabled: true,
      plainDesc: "Custom business compliance deadline."
    };

    if (isLocalMode()) {
      state.deadlines.push({ id: `dl-${Date.now()}`, ...newDeadline });
      saveLocalWorkspace();
    } else {
      const ref = await addDoc(collection(db, "users", state.user.uid, "deadlines"), {
        ...newDeadline,
        createdAt: serverTimestamp()
      });
      state.deadlines.push({ id: ref.id, ...newDeadline });
    }

    el.newDeadlineTitle.value = "";
    el.newDeadlineDate.value = "";
    renderAllViews();
    showToast("Deadline added with reminders ON");
  });
}

// --- PENDING & COMPLETED TASKS (reads/writes users/{uid}/tasks) ---
function renderTasks() {
  const q = state.searchQuery;
  const visible = state.tasks.filter(
    (t) => !q || (t.title || "").toLowerCase().includes(q)
  );
  const pending = visible.filter((t) => t.status !== "completed");
  const completed = visible.filter((t) => t.status === "completed");

  el.pendingTasksCount.textContent = String(pending.length);
  el.completedTasksCount.textContent = String(completed.length);

  el.pendingTasksList.innerHTML =
    pending.length === 0
      ? `<div class="empty-state"><i data-lucide="party-popper"></i><p>No pending tasks right now. Add one above!</p></div>`
      : pending.map((t) => renderTaskCard(t)).join("");

  el.completedTasksList.innerHTML =
    completed.length === 0
      ? `<div class="empty-state"><i data-lucide="list-checks"></i><p>Completed tasks will appear here.</p></div>`
      : completed.map((t) => renderTaskCard(t)).join("");

  document.querySelectorAll(".js-toggle-task").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.id;
      const task = state.tasks.find((t) => t.id === id);
      if (!task || !state.user) return;
      task.status = task.status === "completed" ? "pending" : "completed";
      if (isLocalMode()) {
        saveLocalWorkspace();
      } else {
        await updateDoc(doc(db, "users", state.user.uid, "tasks", id), {
          status: task.status
        });
      }
      renderAllViews();
      showToast(task.status === "completed" ? "Task marked completed!" : "Moved back to pending");
    });
  });

  document.querySelectorAll(".js-delete-task").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.id;
      if (!state.user) return;
      state.tasks = state.tasks.filter((t) => t.id !== id);
      if (isLocalMode()) {
        saveLocalWorkspace();
      } else {
        await deleteDoc(doc(db, "users", state.user.uid, "tasks", id));
      }
      renderAllViews();
      showToast("Task removed");
    });
  });
}

function renderTaskCard(t) {
  const isDone = t.status === "completed";
  return `
    <div class="record-card glass-card">
      <div class="record-card-main">
        <button
          type="button"
          class="task-check-btn ${isDone ? "is-done" : ""} js-toggle-task"
          data-id="${escapeHtml(t.id)}"
          aria-label="${isDone ? "Mark pending" : "Mark completed"}"
        >
          ${isDone ? '<i data-lucide="check"></i>' : ""}
        </button>
        <div>
          <strong class="record-title ${isDone ? "task-title-done" : ""}">${escapeHtml(
    t.title
  )}</strong>
          <p class="record-desc">Due: ${escapeHtml(formatNiceDate(t.dueDate))}</p>
        </div>
      </div>
      <button
        type="button"
        class="btn btn-ghost js-delete-task"
        data-id="${escapeHtml(t.id)}"
        aria-label="Delete task"
      >
        <i data-lucide="trash-2"></i>
      </button>
    </div>`;
}

function initTasks() {
  el.addTaskForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.user) return;
    const title = cleanText(el.newTaskInput.value, 160);
    const dueDate = el.newTaskDue.value || "";
    if (!title) return;

    const newTask = {
      title,
      dueDate,
      status: "pending"
    };

    if (isLocalMode()) {
      state.tasks.unshift({ id: `task-${Date.now()}`, ...newTask });
      saveLocalWorkspace();
    } else {
      const docRef = await addDoc(collection(db, "users", state.user.uid, "tasks"), {
        ...newTask,
        createdAt: serverTimestamp()
      });
      state.tasks.unshift({ id: docRef.id, ...newTask });
    }

    el.newTaskInput.value = "";
    el.newTaskDue.value = "";
    renderAllViews();
    showToast("Task saved");
  });
}

// --- UNUSUAL AMOUNTS ---
function renderUnusualAmounts() {
  const q = state.searchQuery;
  const items = state.unusualAmounts.filter(
    (u) =>
      !q ||
      (u.vendor || "").toLowerCase().includes(q) ||
      (u.reason || "").toLowerCase().includes(q)
  );

  if (items.length === 0) {
    el.unusualList.innerHTML = `
      <div class="glass-card empty-state">
        <i data-lucide="shield-check"></i>
        <p>No unusual bill amounts flagged.</p>
      </div>`;
    return;
  }

  el.unusualList.innerHTML = items
    .map(
      (item) => `
      <article class="record-card glass-card">
        <div class="record-card-main">
          <span class="stats-dot-icon ${
            item.resolved ? "stats-dot-icon--green" : "stats-dot-icon--amber"
          }">
            <i data-lucide="${item.resolved ? "check" : "alert-triangle"}"></i>
          </span>
          <div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <strong class="record-title">${escapeHtml(item.vendor)} — ${escapeHtml(
        formatINR(item.amount)
      )}</strong>
              <span class="${item.resolved ? "badge-pill-green" : "badge-pill-danger"}">${
        item.resolved ? "Reviewed" : "Flagged"
      }</span>
            </div>
            <p class="record-desc">${escapeHtml(item.reason)}</p>
            <p class="record-desc">Typical range: ${escapeHtml(
              item.expectedRange
            )} • Bill date: ${escapeHtml(formatNiceDate(item.billDate))}</p>
          </div>
        </div>
        <div class="record-card-meta">
          <button
            type="button"
            class="btn btn-secondary js-ask-unusual"
            data-vendor="${escapeHtml(item.vendor)}"
            data-amount="${escapeHtml(formatINR(item.amount))}"
          >
            <i data-lucide="bot"></i>
            <span>Ask AI</span>
          </button>
          ${
            item.resolved
              ? ""
              : `<button type="button" class="btn btn-primary js-resolve-unusual" data-id="${escapeHtml(
                  item.id
                )}">Mark Reviewed</button>`
          }
        </div>
      </article>`
    )
    .join("");

  el.unusualList.querySelectorAll(".js-resolve-unusual").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.id;
      const item = state.unusualAmounts.find((u) => u.id === id);
      if (!item || !state.user) return;
      item.resolved = true;
      if (isLocalMode()) {
        saveLocalWorkspace();
      } else {
        await updateDoc(doc(db, "users", state.user.uid, "unusualAmounts", id), {
          resolved: true
        });
      }
      renderAllViews();
      showToast("Marked as reviewed");
    });
  });

  el.unusualList.querySelectorAll(".js-ask-unusual").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prompt = `My bill from ${btn.dataset.vendor} is ${btn.dataset.amount}, which looks higher than usual. What should I check on the GST invoice?`;
      switchPage("chatbot");
      sendChatMessage(prompt);
    });
  });
}

// ============================================================================
// STEP 7: AI CHATBOT (FastAPI POST /chat + GET /health + Firestore Chats)
// ============================================================================
async function checkBackendHealth() {
  try {
    const res = await fetch(`${API_BASE_URL}/health`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.backendOnline = data.status === "ok";
    state.geminiConfigured = Boolean(data.gemini_configured);
    state.geminiOk = Boolean(data.gemini_ok);
  } catch {
    state.backendOnline = false;
    state.geminiConfigured = false;
    state.geminiOk = false;
  }

  if (!state.backendOnline) {
    el.backendStatusText.textContent = "Backend offline - run start-backend.bat";
    el.backendStatusDot.classList.add("is-offline");
    el.backendStatusPill.title = "Backend is offline. Double-click start-backend.bat or run python -m uvicorn.";
  } else if (!state.geminiConfigured || !state.geminiOk) {
    el.backendStatusText.textContent = "AI key missing or invalid";
    el.backendStatusDot.classList.add("is-offline");
    el.backendStatusPill.title = "Backend is running, but Gemini API key failed startup check in backend/.env.";
  } else {
    el.backendStatusText.textContent = "Backend connected";
    el.backendStatusDot.classList.remove("is-offline");
    el.backendStatusPill.title = "FastAPI AI backend and Gemini AI are connected";
  }
}

function renderChatHistory() {
  const hasMessages = state.chats.length > 0;
  el.chatHero.classList.toggle("hidden", hasMessages);
  el.chatToolbar.classList.toggle("hidden", !hasMessages);
  el.chatBox.classList.toggle("hidden", !hasMessages);

  if (!hasMessages) {
    el.chatBox.innerHTML = "";
    return;
  }

  el.chatBox.innerHTML = state.chats
    .map((msg) => {
      const isUser = msg.role === "user";
      return `
        <div class="chat-msg ${isUser ? "chat-msg--user" : "chat-msg--bot"}">
          <div class="chat-bubble">${escapeHtml(msg.text ?? msg.content ?? "")}</div>
        </div>`;
    })
    .join("");

  el.chatBox.scrollTop = el.chatBox.scrollHeight;
}

function appendTypingBubble() {
  const node = document.createElement("div");
  node.id = "typingIndicator";
  node.className = "chat-msg chat-msg--bot";
  node.innerHTML = `
    <div class="chat-bubble typing-bubble">
      <span>Typing</span>
      <span class="typing-dots" aria-hidden="true"><span></span><span></span><span></span></span>
    </div>`;
  el.chatBox.appendChild(node);
  el.chatBox.scrollTop = el.chatBox.scrollHeight;
  return node;
}

async function saveChatTurn(role, text) {
  const cleanMsg = cleanText(text, 2000);
  const entry = {
    role,
    text: cleanMsg,
    time: new Date().toISOString(),
    language: state.profile.language || "English",
    createdAtMs: Date.now()
  };
  state.chats.push(entry);

  if (!state.user) return;
  if (isLocalMode()) {
    saveLocalWorkspace();
    return;
  }
  try {
    const ref = await addDoc(collection(db, "users", state.user.uid, "chats"), {
      ...entry,
      createdAt: serverTimestamp()
    });
    entry.id = ref.id;
  } catch (err) {
    console.warn("Could not save chat message to Firestore:", err);
  }
}

async function sendChatMessage(rawMessage) {
  const message = cleanText(rawMessage ?? el.chatText.value, 1000);
  if (!message) return;

  el.chatText.value = "";
  el.sendBtn.disabled = true;

  const historyPayload = state.chats.map((m) => ({
    role: m.role,
    content: m.text ?? m.content ?? ""
  }));

  await saveChatTurn("user", message);
  renderChatHistory();
  const typingNode = appendTypingBubble();

  try {
    const { idToken } = await getCurrentUserAndToken();
    const headers = { "Content-Type": "application/json" };
    if (idToken) {
      headers.Authorization = `Bearer ${idToken}`;
    }

    const response = await fetch(`${API_BASE_URL}/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        message,
        name: state.profile.name || "Friend",
        language: state.profile.language || "English",
        history: historyPayload
      })
    });

    if (!response.ok) {
      throw new Error(`Server returned ${response.status}`);
    }

    const data = await response.json();
    const reply =
      data.reply ||
      data.response ||
      data.message ||
      data.answer ||
      "I received your message, please ask again if you need more details.";

    state.backendOnline = true;
    state.geminiConfigured = true;
    state.geminiOk = true;
    el.backendStatusText.textContent = "Backend connected";
    el.backendStatusDot.classList.remove("is-offline");

    typingNode.remove();
    await saveChatTurn("assistant", reply);
    renderChatHistory();
  } catch (err) {
    console.warn("Chat backend unreachable:", err);
    typingNode.remove();
    const friendlyOfflineReply =
      `I couldn't reach the ComplyBase AI server at ${API_BASE_URL}/chat right now. ` +
      `Start the backend with "python -m uvicorn main:app --app-dir backend --reload --port 8000" and try again.`;
    await saveChatTurn("assistant", friendlyOfflineReply);
    renderChatHistory();
  } finally {
    el.sendBtn.disabled = false;
    el.chatText.focus();
  }
}

function initChatbot() {
  el.chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    sendChatMessage();
  });

  el.quickChips.querySelectorAll(".chip-btn").forEach((chip) => {
    chip.addEventListener("click", () => {
      sendChatMessage(chip.dataset.prompt);
    });
  });

  el.clearChatBtn.addEventListener("click", async () => {
    if (!state.user) return;
    const oldChats = [...state.chats];
    state.chats = [];
    renderChatHistory();
    renderIcons();

    if (isLocalMode()) {
      saveLocalWorkspace();
      showToast("Started a fresh chat");
      return;
    }

    for (const msg of oldChats) {
      if (msg.id) {
        await deleteDoc(doc(db, "users", state.user.uid, "chats", msg.id));
      }
    }
    showToast("Started a fresh chat");
  });
}

// ============================================================================
// BOOTSTRAP
// ============================================================================
function boot() {
  initTheme();
  initNavigation();
  initAuthUI();
  initProfileAndLanguage();
  initDashboardControls();
  initScanner();
  initMissingDocsForm();
  initCalendarControls();
  initTasks();
  initChatbot();
  renderIcons();
  checkBackendHealth();
  setInterval(checkBackendHealth, 15000);
  el.backendStatusPill.addEventListener("click", checkBackendHealth);

  // If Firebase keys aren't pasted yet, restore local preview session or show auth gate
  if (!isFirebaseConfigured()) {
    try {
      const savedLocal = JSON.parse(localStorage.getItem(LOCAL_SESSION_KEY) || "null");
      if (savedLocal?.uid) {
        enterLocalSession({
          uid: savedLocal.uid,
          profileDefaults: {
            name: "Guest",
            businessName: "Guest Business",
            email: "",
            gstin: "",
            phone: "",
            businessType: "Retail / Kirana Shop",
            language: "English",
            isGuest: savedLocal.uid === "guest"
          }
        });
        markAuthReady();
        renderIcons();
        return;
      }
    } catch {
      localStorage.removeItem(LOCAL_SESSION_KEY);
    }

    markAuthReady();
    el.authLoading.classList.add("hidden");
    el.appShell.classList.add("hidden");
    el.authGate.classList.remove("hidden");
    el.firebaseSetupBanner.classList.remove("hidden");
    renderIcons();
    return;
  }

  // Real Firebase Auth listener (waits before enabling scanner, keeps sessions across refresh)
  const authReadyTimeout = setTimeout(() => {
    markAuthReady();
    if (!state.user) {
      el.authLoading.classList.add("hidden");
      el.appShell.classList.add("hidden");
      el.authGate.classList.remove("hidden");
    }
  }, 4500);

  onAuthStateChanged(
    auth,
    async (user) => {
      clearTimeout(authReadyTimeout);
      el.authLoading.classList.add("hidden");

      if (!user) {
        cleanupRealtimeListeners();
        state.user = null;
        state.authMode = "firebase";
        markAuthReady();
        el.appShell.classList.add("hidden");
        el.authGate.classList.remove("hidden");
        renderIcons();
        return;
      }

      console.info("[ComplyBase Auth] Session ready:", {
        uid: user.uid,
        isAnonymous: Boolean(user.isAnonymous),
        emailVerified: Boolean(user.emailVerified)
      });

      state.authMode = "firebase";
      state.user = user;
      markAuthReady();
      el.authGate.classList.add("hidden");
      el.appShell.classList.remove("hidden");

      try {
        await loadUserData(user);
      } catch (err) {
        console.error("[ComplyBase Firestore] Error loading user data:", err);
        syncProfileToUI();
        renderAllViews();
        showToast("Signed in! Publish firestore.rules to enable cloud saving.");
      }
    },
    (err) => {
      clearTimeout(authReadyTimeout);
      markAuthReady();
      el.authLoading.classList.add("hidden");
      el.appShell.classList.add("hidden");
      el.authGate.classList.remove("hidden");
      showFormAlert(el.authAlert, getFriendlyAuthError(err));
    }
  );
}

boot();
