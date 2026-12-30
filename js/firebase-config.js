// Firebase settings for the shared database (Firebase console → Project settings → Your apps).
// These values are not secret: access is controlled by sign-in and firestore.rules.
// With apiKey empty, the app runs in "this browser only" mode (data kept in localStorage).
//
// Paste only the values between the braces. The console's snippet starts with
// "const firebaseConfig =", but the app needs the "export const FIREBASE_CONFIG =" line below.
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyDotUgOOwPJd6FuK2VrHkdoff9AiLaO36A",
  authDomain: "pokemon-companion-381bf.firebaseapp.com",
  projectId: "pokemon-companion-381bf",
  storageBucket: "pokemon-companion-381bf.firebasestorage.app",
  messagingSenderId: "1002448328528",
  appId: "1:1002448328528:web:bc300e6aa151d848297e55",
};

// Google sign-in client ID: Firebase console → Authentication → Sign-in method → Google →
// "Web SDK configuration" → Web client ID. It ends in .apps.googleusercontent.com and isn't secret.
// With it, sign-in uses Google's own button on this page, which works on GitHub Pages. Without it,
// the app falls back to Firebase's pop-up, which many browsers break when the app isn't hosted on
// the Firebase authDomain (the pop-up closes and nothing happens).
// The client ID's "Authorized JavaScript origins" (Google Cloud console → APIs & Services →
// Credentials) must list every address the app runs on, such as https://nicole-aylin.github.io.
export const GOOGLE_CLIENT_ID = "1002448328528-5505pmrc3ur0i00fcppm3l2lc0trh0gl.apps.googleusercontent.com";

// The private Cloud Storage bucket that holds the sprites (SETUP.md → Sprites), by name only:
// no gs:// in front. Only people signed in with Google can read it (storage.rules): any Google
// account, not only your players. With this empty, the
// app looks for the sprites in assets/sprites/ instead, which only exists on the GM's PC: the
// sprites aren't published with the site (.gitignore).
export const SPRITE_BUCKET = "pokemon-companion-381bf.firebasestorage.app";
