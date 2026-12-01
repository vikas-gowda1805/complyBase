/**
 * ============================================================================
 * ComplyBase — Firebase Configuration
 * ============================================================================
 *
 * STEP-BY-STEP GUIDE TO ADD YOUR FIREBASE KEYS:
 * 1. Go to https://console.firebase.google.com/ and create/open your project.
 * 2. Click the Gear icon (Project Settings) -> General -> Your apps.
 *    - Click the Web icon (`</>`), register "ComplyBase", and copy `firebaseConfig`.
 * 3. Paste each value below (normal Firebase web config only, never Gemini keys).
 * 4. Enable Sign-in providers in Firebase Console -> Authentication -> Sign-in method:
 *    - Email/Password (enable)
 *    - Google (enable & choose support email)
 *    - Anonymous (enable for "Continue as Guest")
 * 5. In Authentication -> Settings -> Authorized domains, make sure `localhost`
 *    and `127.0.0.1` are listed.
 * ============================================================================
 */

import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

// Replace every "YOUR_..." placeholder below with your Firebase Web App config
const firebaseConfig = {
  apiKey: "YOUR_FIREBASE_API_KEY",
  authDomain: "YOUR_PROJECT_ID.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT_ID.firebasestorage.app",
  messagingSenderId: "YOUR_MESSAGING_SENDER_ID",
  appId: "YOUR_FIREBASE_APP_ID"
};

/**
 * Returns true once real Firebase keys have replaced the placeholders.
 * @returns {boolean}
 */
export function isFirebaseConfigured() {
  return (
    Boolean(firebaseConfig.apiKey) &&
    !firebaseConfig.apiKey.startsWith("YOUR_") &&
    !firebaseConfig.projectId.startsWith("YOUR_")
  );
}

// Initialize Firebase App, Authentication, and Cloud Firestore
const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

// Google Sign-In provider
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: "select_account"
});
