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

import readline from "node:readline";
import { initializeApp } from "firebase/app";
import { getAuth, signInWithEmailAndPassword } from "firebase/auth";
import {
  getFirestore,
  collection,
  getDocs,
  writeBatch,
} from "firebase/firestore";

const APPLY = process.argv.includes("--apply");

// Ko'rinadigan savol (email uchun)
function ask(query) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(query, (a) => { rl.close(); resolve(a.trim()); });
  });
}

// Yashirin savol — parolni yozganda `*` ko'rsatadi
function askHidden(query) {
  return new Promise((resolve) => {
    process.stdout.write(query);
    const stdin = process.stdin;
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let input = "";
    const onData = (ch) => {
      if (ch === "\r" || ch === "\n" || ch === "\u0004") {
        stdin.setRawMode?.(false);
        stdin.pause();
        stdin.removeListener("data", onData);
        process.stdout.write("\n");
        resolve(input);
      } else if (ch === "\u0003") {
        process.stdout.write("\n");
        process.exit(1);
      } else if (ch === "\u007f" || ch === "\b") {
        if (input.length) { input = input.slice(0, -1); process.stdout.write("\b \b"); }
      } else {
        input += ch;
        process.stdout.write("*");
      }
    };
    stdin.on("data", onData);
  });
}

async function getCredentials() {
  let email = process.env.FB_EMAIL;
  let password = process.env.FB_PASSWORD;
  if (!email) {
    const ans = await ask("Email [f2472839@gmail.com]: ");
    email = ans || "f2472839@gmail.com";
  }
  if (!password) {
    password = await askHidden("Parol: ");
  }
  return { email, password };
}

// Dastur ishlatadigan to'g'ri client config (src/firebase/config.ts bilan bir xil).
// Bu qiymatlar maxfiy emas — ular saytning JS to'plamida ham ochiq.
// (.env.local dagi eski kalitga tayanmaymiz.)
const firebaseConfig = {
  projectId: "studio-4209846898-d5885",
  appId: "1:619088904904:web:aa308ecfe1fbbfcb551bfd",
  apiKey: "AIzaSyBU9fDCniS_vKWht2yg2wZ5-cfJg1-lPrY",
  authDomain: "studio-4209846898-d5885.firebaseapp.com",
  storageBucket: "studio-4209846898-d5885.appspot.com",
  messagingSenderId: "619088904904",
};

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
  const { email, password } = await getCredentials();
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
