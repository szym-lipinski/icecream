// Konfiguracja projektu Firebase (Firebase Realtime Database).
export const firebaseConfig = {
  apiKey: 'AIzaSyA34gBWHnNMlfn4uZyG6W07RNb_stD92sw',
  authDomain: 'icecream-game-60a41.firebaseapp.com',
  databaseURL: 'https://icecream-game-60a41-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'icecream-game-60a41',
  storageBucket: 'icecream-game-60a41.firebasestorage.app',
  messagingSenderId: '241743309319',
  appId: '1:241743309319:web:7d06f46a4e4547923858a2',
};

export function isFirebaseConfigured(cfg = firebaseConfig) {
  return Boolean(cfg && cfg.apiKey && cfg.databaseURL && cfg.projectId);
}
