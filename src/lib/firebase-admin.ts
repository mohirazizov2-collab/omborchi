import "server-only";

import { applicationDefault, cert, getApps, initializeApp, type App } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { firebaseConfig } from "@/firebase/config";

function readEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function readBase64Env(name: string): string | undefined {
  const value = readEnv(name);
  return value ? Buffer.from(value, "base64").toString("utf8").trim() || undefined : undefined;
}

// Env nomlari: FIREBASE_ADMIN_* (App Hosting / lokal) yoki FIREBASE_* (Vercel sozlamalari).
// Project ID topilmasa, klient konfiguratsiyasidagi (ochiq) ID ishlatiladi — build yiqilmaydi.
const projectId =
  readEnv("FIREBASE_ADMIN_PROJECT_ID") ??
  readEnv("FIREBASE_PROJECT_ID") ??
  readEnv("GCLOUD_PROJECT") ??
  readEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID") ??
  firebaseConfig.projectId;

const clientEmail =
  readEnv("FIREBASE_ADMIN_CLIENT_EMAIL") ?? readEnv("FIREBASE_CLIENT_EMAIL");
const rawPrivateKey =
  readEnv("FIREBASE_ADMIN_PRIVATE_KEY") ??
  readEnv("FIREBASE_PRIVATE_KEY") ??
  readBase64Env("FIREBASE_PRIVATE_KEY_BASE64");

if (Boolean(clientEmail) !== Boolean(rawPrivateKey)) {
  throw new Error(
    "Firebase Admin: client email va private key birga berilishi kerak."
  );
}

// Klient project ID bilan server project ID mos kelishini ogohlantirish
const clientProjectId = readEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID");
if (clientProjectId && clientProjectId !== projectId) {
  console.warn(
    `[firebase-admin] Project mos emas: klient="${clientProjectId}", server="${projectId}".`
  );
}

// Service account boshqa project’dan bo‘lsa, ogohlantirish
if (clientEmail && !clientEmail.endsWith(`@${projectId}.iam.gserviceaccount.com`)) {
  console.warn(
    `[firebase-admin] Service account (${clientEmail}) project "${projectId}" ga tegishli emas ko‘rinadi.`
  );
}

const APP_NAME = "omborchi-admin";
const existingApp = getApps().find((app) => app.name === APP_NAME);

const adminApp: App =
  existingApp ??
  initializeApp(
    {
      credential:
        clientEmail && rawPrivateKey
          ? cert({
              projectId,
              clientEmail,
              privateKey: rawPrivateKey.replace(/\\n/g, "\n"),
            })
          : applicationDefault(),
      projectId,
    },
    APP_NAME
  );

export const adminProjectId = projectId;
export const adminCredentialType = clientEmail ? "service-account" : "application-default";

export const adminAuth = getAuth(adminApp);
export const adminDb = getFirestore(adminApp);

console.info(
  `[firebase-admin] project=${projectId} credential=${adminCredentialType}`
);
