/**
 * Qoldiqlarni qayta hisoblash (reconciliation) skripti.
 *
 * Maqsad: har bir mahsulotning global `product.stock` qiymatini
 * o'sha mahsulotning barcha omborlardagi `inventory.stock` yig'indisiga
 * tenglashtirish. Ya'ni `inventory` — yagona haqiqat manbai.
 *
 * Xavfsizlik:
 *   - Standart rejim DRY-RUN: hech narsa yozilmaydi, faqat o'zgarishlar ko'rsatiladi.
 *   - Haqiqatan yozish uchun `--apply` bayrog'i kerak.
 *   - Inventar yozuvi umuman yo'q mahsulotlar O'ZGARTIRILMAYDI (xavfsizlik uchun
 *     o'tkazib yuboriladi va alohida sanaladi) — chunki ularning qoldig'i
 *     noma'lum yoki "cheksiz" bo'lishi mumkin.
 *
 * Ishlatish (loyiha ildizidan):
 *   # Faqat ko'rsatish (hech narsa o'zgarmaydi):
 *   FB_EMAIL=f2472839@gmail.com FB_PASSWORD='PAROL' node scripts/reconcile-stock.mjs
 *
 *   # Haqiqatan yozish:
 *   FB_EMAIL=f2472839@gmail.com FB_PASSWORD='PAROL' node scripts/reconcile-stock.mjs --apply
 *
 * Firebase ochiq (public) sozlamalari .env.local dan o'qiladi.
 */

import { readFileSync } from "node:fs";
import { initializeApp } from "firebase/app";
import { getAuth, signInWithEmailAndPassword } from "firebase/auth";
import {
  getFirestore,
  collection,
  getDocs,
  writeBatch,
} from "firebase/firestore";

// .env.local dan NEXT_PUBLIC_* kalitlarni yuklash (dotenv kerak emas)
function loadEnvLocal(path) {
  try {
    const txt = readFileSync(path, "utf8");
    for (const line of txt.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    }
  } catch {
    /* .env.local bo'lmasa, env'dan olinadi */
  }
}
loadEnvLocal(".env.local");

const APPLY = process.argv.includes("--apply");

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

const email = process.env.FB_EMAIL;
const password = process.env.FB_PASSWORD;

if (!firebaseConfig.apiKey || !firebaseConfig.projectId) {
  console.error("❌ Firebase ochiq sozlamalari topilmadi (.env.local yoki NEXT_PUBLIC_* env).");
  process.exit(1);
}
if (!email || !password) {
  console.error("❌ FB_EMAIL va FB_PASSWORD env o'zgaruvchilari kerak (super admin login).");
  process.exit(1);
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

async function reconcileScope(label, productsRef, inventoryRef) {
  const [prodSnap, invSnap] = await Promise.all([
    getDocs(productsRef),
    getDocs(inventoryRef),
  ]);

  // Mahsulot bo'yicha inventar yig'indisi (barcha omborlar)
  const invSum = {};
  invSnap.forEach((d) => {
    const data = d.data();
    const pid = data.productId;
    if (pid) invSum[pid] = (invSum[pid] || 0) + num(data.stock);
  });

  const ops = [];
  let skipped = 0;
  prodSnap.forEach((d) => {
    const pid = d.id;
    const current = num(d.data().stock);
    if (!(pid in invSum)) {
      skipped++; // inventar yozuvi yo'q — tegmaymiz
      return;
    }
    const target = invSum[pid];
    if (target !== current) {
      const name = d.data().name || pid;
      console.log(`  • ${name}: ${current} → ${target}`);
      ops.push({ ref: d.ref, target });
    }
  });

  console.log(
    `[${label}] mahsulotlar: ${prodSnap.size}, o'zgaradi: ${ops.length}, ` +
      `inventarsiz (o'tkazildi): ${skipped}`
  );

  if (APPLY && ops.length) {
    for (let i = 0; i < ops.length; i += 400) {
      const batch = writeBatch(db);
      for (const op of ops.slice(i, i + 400)) {
        batch.update(op.ref, { stock: op.target, updatedAt: new Date().toISOString() });
      }
      await batch.commit();
    }
    console.log(`[${label}] ✅ ${ops.length} ta mahsulot yangilandi.`);
  }
  return ops.length;
}

(async () => {
  await signInWithEmailAndPassword(auth, email, password);
  console.log(
    `🔐 Kirildi: ${email}\n` +
      `Rejim: ${APPLY ? "APPLY — o'zgarishlar YOZILADI" : "DRY-RUN — hech narsa yozilmaydi"}\n`
  );

  let total = 0;

  // 1) Ildiz kolleksiyalari (super admin / umumiy ma'lumotlar)
  console.log("── Ildiz (root) ──");
  total += await reconcileScope("root", collection(db, "products"), collection(db, "inventory"));

  // 2) Korxonalar (agar multi-tenant ma'lumot bo'lsa)
  try {
    const comps = await getDocs(collection(db, "companies"));
    for (const c of comps.docs) {
      console.log(`── Korxona: ${c.id} ──`);
      total += await reconcileScope(
        `company:${c.id}`,
        collection(db, "companies", c.id, "products"),
        collection(db, "companies", c.id, "inventory")
      );
    }
  } catch {
    console.log("ℹ️  'companies' o'qilmadi (ehtimol yo'q yoki ruxsat yo'q) — o'tkazildi.");
  }

  console.log(
    `\n${APPLY ? "✅ Tugadi." : "ℹ️  DRY-RUN tugadi."} Jami o'zgaradigan mahsulotlar: ${total}` +
      (APPLY ? "" : "\nYozish uchun qayta ishga tushiring: ... node scripts/reconcile-stock.mjs --apply")
  );
  process.exit(0);
})().catch((e) => {
  console.error("❌ Xatolik:", e?.message || e);
  process.exit(1);
});
