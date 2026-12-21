"use client";
 
import { useState, useMemo } from "react";
import { OmniSidebar } from "@/components/layout/sidebar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ShieldCheck, UserPlus, Search, Loader2, Edit2, Trash2,
  Lock, Eye, EyeOff, Users, KeyRound, ChevronDown, ChevronUp,
  CheckCircle2, UserCog, LayoutGrid,
} from "lucide-react";
import { useCollection, useFirestore, useMemoFirebase, useUser } from "@/firebase";
import {
  collection, doc, addDoc, updateDoc, deleteDoc, serverTimestamp, setDoc,
} from "firebase/firestore";
 
import { initializeApp, deleteApp } from "firebase/app";
import { createUserWithEmailAndPassword, getAuth, deleteUser, signOut } from "firebase/auth";
import { firebaseConfig } from "@/firebase/config";
import { companyAuthEmail, tenantCollection, tenantDoc } from "@/lib/tenancy";
 
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
 
// ─── Konstantlar ──────────────────────────────────────────────────
 
const ROLES = [
  "Super Admin",
  "Admin",
  "Menejer",
  "Sotuvchi",
  "Ombor boshlig'i",
  "Hisobchi",
  "Ishchi",
] as const;
type Role = (typeof ROLES)[number];
 
const ALL_MODULES = [
  { key: "dashboard",  label: "Bosh sahifa (Dashboard)" },
  { key: "sales",      label: "Sotuv" },
  { key: "inventory",  label: "Inventarizatsiya" },
  { key: "warehouse",  label: "Ombor" },
  { key: "products",   label: "Mahsulotlar" },
  { key: "staff",      label: "Xodimlar" },
  { key: "finance",    label: "Moliya / Kassa" },
  { key: "reports",    label: "Hisobotlar" },
  { key: "settings",   label: "Sozlamalar" },
  { key: "suppliers",  label: "Ta'minotchilar" },
  { key: "clients",    label: "Mijozlar" },
  { key: "production", label: "Ishlab chiqarish" },
] as const;
type ModuleKey = (typeof ALL_MODULES)[number]["key"];
 
const MODULE_ACTIONS = ["view", "create", "edit", "delete"] as const;
type Action = (typeof MODULE_ACTIONS)[number];
 
const ACTION_LABELS: Record<Action, string> = {
  view:   "Ko'rish",
  create: "Yaratish",
  edit:   "Tahrirlash",
  delete: "O'chirish",
};
 
type Permissions = Partial<Record<ModuleKey, Action[]>>;
 
// ─── Eski format konvertori ────────────────────────────────────────
// Firestore'da eski permissions format: { analitika: { dashboard: true } }
// Yangi format: { dashboard: ["view", "create"] }
// Bu funksiya ikkalasini ham qabul qiladi
function normalizePermissions(raw: unknown): Permissions {
  if (!raw || typeof raw !== "object") return {};
  const result: Permissions = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      // Yangi format: ["view", "create", ...]
      result[key as ModuleKey] = value.filter(v => MODULE_ACTIONS.includes(v as Action)) as Action[];
    } else if (typeof value === "boolean") {
      // Eski format: true/false
      result[key as ModuleKey] = value ? [...MODULE_ACTIONS] : [];
    } else if (typeof value === "object" && value !== null) {
      // Eski nested format: { dashboard: true, harakatlar: true }
      // Bu holda key = modul nomi, va ichidagi keylar action nomi
      const actions: Action[] = [];
      for (const [subKey, subVal] of Object.entries(value as Record<string, unknown>)) {
        if (subVal === true && MODULE_ACTIONS.includes(subKey as Action)) {
          actions.push(subKey as Action);
        }
      }
      // Agar subkey action emas, modul nomi bo'lsa — butun modulni view sifatida qo'shamiz
      if (actions.length === 0 && Object.values(value as Record<string, unknown>).some(v => v === true)) {
        result[key as ModuleKey] = ["view"] as Action[];
      } else {
        result[key as ModuleKey] = actions;
      }
    }
  }
  return result;
}
 
// Xavfsiz array olish (crash oldini olish)
function safeArray(val: unknown): Action[] {
  if (Array.isArray(val)) return val as Action[];
  return [];
}
 
const DEFAULT_PERMISSIONS: Record<Role, Permissions> = {
  "Super Admin":      Object.fromEntries(ALL_MODULES.map(m => [m.key, [...MODULE_ACTIONS]])) as Permissions,
  "Admin":            Object.fromEntries(ALL_MODULES.map(m => [m.key, ["view","create","edit"] as Action[]])) as Permissions,
  "Menejer":          { dashboard:["view"], sales:["view","create","edit"], products:["view"], clients:["view","create","edit"], reports:["view"] },
  "Sotuvchi":         { dashboard:["view"], sales:["view","create"], products:["view"], clients:["view"] },
  "Ombor boshlig'i":  { dashboard:["view"], warehouse:["view","create","edit","delete"], inventory:["view","create","edit"], products:["view"] },
  "Hisobchi":         { dashboard:["view"], finance:["view","create","edit"], reports:["view","create"] },
  "Ishchi":           { dashboard:["view"] },
};
 
// ─── Tiplar ───────────────────────────────────────────────────────
 
interface StaffMember {
  id: string;
  // Firestore "users" collection fieldlari
  firstName:  string;
  lastName:   string;
  fullName?:  string;
  email:      string;
  username?:  string;
  role:       Role;
  permissions: Permissions;
  createdAt?: unknown;
  updatedAt?: unknown;
  // Qo'shimcha fieldlar (yangi qo'shiladiganlar uchun)
  phone?:     string;
  position?:  string;
  status?:    "active" | "inactive";
  hasLogin?:  boolean;
  uid?:       string;
}
 
type FormData = {
  firstName:   string;
  lastName:    string;
  email:       string;
  phone:       string;
  position:    string;
  role:        Role;
  hasLogin:    boolean;
  status:      "active" | "inactive";
  permissions: Permissions;
};
 
const initialForm: FormData = {
  firstName:   "",
  lastName:    "",
  email:       "",
  phone:       "",
  position:    "",
  role:        "Sotuvchi",
  hasLogin:    false,
  status:      "active",
  permissions: DEFAULT_PERMISSIONS["Sotuvchi"],
};
 
// ─── RoleBadge ────────────────────────────────────────────────────
 
function RoleBadge({ role }: { role: Role }) {
  const styles: Record<Role, string> = {
    "Super Admin":     "bg-purple-100 text-purple-700 border-purple-200",
    "Admin":           "bg-blue-100 text-blue-700 border-blue-200",
    "Menejer":         "bg-indigo-100 text-indigo-700 border-indigo-200",
    "Sotuvchi":        "bg-orange-100 text-orange-700 border-orange-200",
    "Ombor boshlig'i": "bg-amber-100 text-amber-700 border-amber-200",
    "Hisobchi":        "bg-emerald-100 text-emerald-700 border-emerald-200",
    "Ishchi":          "bg-slate-100 text-slate-700 border-slate-200",
  };
  return (
    <span className={cn("px-2 py-0.5 rounded text-[10px] font-bold border uppercase tracking-tight", styles[role] ?? "bg-slate-100 text-slate-700 border-slate-200")}>
      {role}
    </span>
  );
}
 
// ─── ASOSIY KOMPONENT ─────────────────────────────────────────────
 
export default function StaffManagementPage() {
  const { toast } = useToast();
  const db = useFirestore();
  const { role: currentUserRole, companyId } = useUser();
 
  const isSuperAdmin = currentUserRole === "Super Admin";
 
  const [searchQuery, setSearchQuery]         = useState("");
  const [filterRole, setFilterRole]           = useState<"all" | Role>("all");
  const [filterStatus, setFilterStatus]       = useState<"all" | "active" | "inactive">("all");
  const [isModalOpen, setIsModalOpen]         = useState(false);
  const [editingId, setEditingId]             = useState<string | null>(null);
  const [loading, setLoading]                 = useState(false);
  const [deleteConfirm, setDeleteConfirm]     = useState<string | null>(null);
  const [showPass, setShowPass]               = useState(false);
  const [password, setPassword]               = useState("");
  const [formData, setFormData]               = useState<FormData>(initialForm);
  const [activeTab, setActiveTab]             = useState("main");
  const [expandedModules, setExpandedModules] = useState<Record<string, boolean>>({});
 
  // ── Firebase: "users" collection dan o'qish ──
  // ⚠️ ASOSIY TUZATISH: "staff" → "users"
  const usersQuery = useMemoFirebase(
    () => db ? tenantCollection(db, companyId, "users") : null,
    [db, companyId]
  );
  const { data: usersList, isLoading } = useCollection(usersQuery);
 
  // ── Filtrlangan ro'yxat ──
  const filtered = useMemo(() => {
    if (!usersList) return [];
    let list = usersList as unknown as StaffMember[];
    if (filterRole !== "all")   list = list.filter(s => s.role === filterRole);
    if (filterStatus !== "all") list = list.filter(s => (s.status ?? "active") === filterStatus);
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      list = list.filter(s =>
        `${s.firstName} ${s.lastName}`.toLowerCase().includes(q) ||
        s.email?.toLowerCase().includes(q) ||
        s.phone?.includes(q)
      );
    }
    return list;
  }, [usersList, searchQuery, filterRole, filterStatus]);
 
  // ── Statistika ──
  const stats = useMemo(() => {
    const list = (usersList as unknown as StaffMember[]) ?? [];
    return {
      total:     list.length,
      active:    list.filter(s => (s.status ?? "active") === "active").length,
      withLogin: list.filter(s => s.hasLogin !== false).length, // email bor = logini bor
    };
  }, [usersList]);
 
  // ── Modal ochish ──
  const openCreate = () => {
    setFormData(initialForm);
    setPassword("");
    setEditingId(null);
    setActiveTab("main");
    setExpandedModules({});
    setIsModalOpen(true);
  };
 
  const openEdit = (member: StaffMember) => {
    const role = member.role ?? "Sotuvchi";
    // ⚠️ ASOSIY TUZATISH: eski format permissions ni normalize qilamiz
    const permissions = Object.keys(normalizePermissions(member.permissions)).length > 0
      ? normalizePermissions(member.permissions)
      : DEFAULT_PERMISSIONS[role];
    setFormData({
      firstName:   member.firstName  ?? "",
      lastName:    member.lastName   ?? "",
      email:       member.username  ?? member.email ?? "",
      phone:       member.phone      ?? "",
      position:    member.position   ?? "",
      role,
      hasLogin:    member.hasLogin   ?? true,
      status:      member.status     ?? "active",
      permissions,
    });
    setPassword("");
    setEditingId(member.id);
    setActiveTab("main");
    setExpandedModules({});
    setIsModalOpen(true);
  };
 
  const closeModal = () => {
    setIsModalOpen(false);
    setEditingId(null);
    setPassword("");
    setFormData(initialForm);
  };
 
  // ── Rol o'zgarganda standart ruxsatlarni yuklash ──
  const handleRoleChange = (role: Role) => {
    setFormData(prev => ({
      ...prev,
      role,
      permissions: DEFAULT_PERMISSIONS[role],
    }));
  };
 
  // ── Ruxsat toggle ──
  const toggleAction = (moduleKey: ModuleKey, action: Action) => {
    setFormData(prev => {
      const current: Action[] = safeArray(prev.permissions[moduleKey]);
      const has = current.includes(action);
      const updated = has ? current.filter(a => a !== action) : [...current, action];
      return { ...prev, permissions: { ...prev.permissions, [moduleKey]: updated } };
    });
  };
 
  const toggleModule = (moduleKey: ModuleKey, checked: boolean) => {
    setFormData(prev => ({
      ...prev,
      permissions: {
        ...prev.permissions,
        [moduleKey]: checked ? [...MODULE_ACTIONS] : [],
      },
    }));
  };
 
  // ── Saqlash ──
  const handleSubmit = async () => {
    if (!formData.firstName || !formData.lastName) {
      toast({ title: "Xatolik", description: "Ism va Familiya majburiy!", variant: "destructive" });
      return;
    }
    if (!editingId && (!formData.email || !password)) {
      toast({ title: "Xatolik", description: "Login va parol majburiy!", variant: "destructive" });
      return;
    }
    if (!editingId && password.length < 8) {
      toast({ title: "Xatolik", description: "Parol kamida 8 ta belgidan iborat bo'lishi kerak!", variant: "destructive" });
      return;
    }
    if (!editingId && companyId && !/^[a-z0-9][a-z0-9._-]{2,39}$/i.test(formData.email.trim())) {
      toast({ title: "Xatolik", description: "Login 3–40 belgidan iborat bo‘lsin; harf, raqam, . _ - belgilaridan foydalaning.", variant: "destructive" });
      return;
    }
    if (!editingId && companyId && companyId.length + formData.email.trim().length > 59) {
      toast({ title: "Xatolik", description: "Korxona ID va login uzunligi birgalikda 59 belgidan oshmasin.", variant: "destructive" });
      return;
    }
    setLoading(true);
    try {
      if (editingId) {
        // ── EDIT: faqat ma'lumotlarni yangilash (email/parol o'zgarmaydi) ──
        const payload = {
          firstName:   formData.firstName,
          lastName:    formData.lastName,
          fullName:    `${formData.firstName} ${formData.lastName}`,
          phone:       formData.phone,
          position:    formData.position,
          role:        formData.role,
          status:      formData.status,
          permissions: formData.permissions,
          updatedAt:   serverTimestamp(),
        };
        await updateDoc(tenantDoc(db!, companyId, "users", editingId), payload);
        toast({ title: "Yangilandi ✓", description: `${formData.firstName} ma'lumotlari saqlandi` });
      } else {
        // ── CREATE: Firebase Auth + Firestore users ──
        const login = formData.email.trim().toLowerCase();
        const authEmail = companyId ? companyAuthEmail(companyId, login) : login;
        const secondaryApp = initializeApp(firebaseConfig, `employee-${Date.now()}`);
        const secondaryAuth = getAuth(secondaryApp);
        try {
          const cred = await createUserWithEmailAndPassword(secondaryAuth, authEmail, password);
          const uid = cred.user.uid;
          try {
            await setDoc(tenantDoc(db!, companyId, "users", uid), {
              id:          uid,
              firstName:   formData.firstName,
              lastName:    formData.lastName,
              fullName:    `${formData.firstName} ${formData.lastName}`,
              email:       authEmail,
              ...(companyId ? { companyId, username: login } : {}),
              phone:       formData.phone,
              position:    formData.position,
              role:        formData.role,
              status:      formData.status,
              permissions: formData.permissions,
              hasLogin:    true,
              uid:         uid,
              createdAt:   serverTimestamp(),
              updatedAt:   serverTimestamp(),
            });
          } catch (error) {
            try {
              await deleteUser(cred.user);
            } catch (cleanupError) {
              console.error("Failed to remove orphaned employee auth account:", cleanupError);
            }
            throw error;
          }
        } finally {
          try {
            await signOut(secondaryAuth);
          } catch (cleanupError) {
            console.error("Failed to sign out temporary employee account:", cleanupError);
          }
          try {
            await deleteApp(secondaryApp);
          } catch (cleanupError) {
            console.error("Failed to delete temporary employee Firebase app:", cleanupError);
          }
        }
        toast({ title: "Qo'shildi ✓", description: `${formData.firstName} tizimga qo'shildi` });
      }
      closeModal();
    } catch (e: unknown) {
      const err = e as { code?: string; message?: string };
      console.error("Firebase xatolik:", err);
      const msg =
        err?.code === "auth/email-already-in-use"
          ? "Bu email allaqachon ishlatilmoqda"
          : err?.code === "auth/weak-password"
          ? "Parol kamida 8 ta belgidan iborat bo'lishi kerak"
          : err?.code === "auth/invalid-email"
          ? "Email formati noto'g'ri"
          : err?.code === "permission-denied"
          ? "Firestore ruxsati yo'q (Security Rules)"
          : `Xatolik: ${err?.message ?? "Noma'lum xato"}`;
      toast({ title: "Xatolik", description: msg, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
 
  // ── O'chirish (faqat Firestore'dan, Auth'dan admin SDK kerak) ──
  const handleDelete = async (id: string) => {
    if (!db) return;
    try {
      await deleteDoc(tenantDoc(db, companyId, "users", id));
      toast({ title: "O'chirildi", description: "Foydalanuvchi ma'lumotlari o'chirildi" });
      setDeleteConfirm(null);
    } catch {
      toast({ title: "Xatolik", variant: "destructive" });
    }
  };
 
  if (isLoading)
    return (
      <div className="flex h-screen items-center justify-center">
        <Loader2 className="animate-spin text-blue-600 w-8 h-8" />
      </div>
    );
 
  return (
    <div className="flex min-h-screen bg-[#f1f5f9]">
      <OmniSidebar />
 
      <main className="flex-1 flex flex-col overflow-hidden">
 
        {/* TOP BAR */}
        <div className="bg-white border-b border-slate-200 px-6 py-3 flex items-center gap-3 flex-wrap">
          <ShieldCheck className="w-5 h-5 text-blue-600" />
          <h1 className="text-base font-semibold text-slate-800">Xodimlar va foydalanuvchilar</h1>
          <div className="flex-1" />
          {isSuperAdmin && (
            <Button
              size="sm"
              onClick={openCreate}
              className="bg-orange-500 hover:bg-orange-600 text-white gap-1"
            >
              <UserPlus className="w-4 h-4" /> Foydalanuvchi qo&apos;shish
            </Button>
          )}
        </div>
 
        {/* STATISTIKA */}
        <div className="px-6 py-4 grid grid-cols-3 gap-3">
          {[
            { label: "Jami xodim", value: stats.total,     icon: <Users className="w-4 h-4" />,        color: "text-slate-700" },
            { label: "Faol",       value: stats.active,    icon: <CheckCircle2 className="w-4 h-4" />, color: "text-emerald-600" },
            { label: "Logini bor", value: stats.withLogin, icon: <KeyRound className="w-4 h-4" />,     color: "text-blue-600" },
          ].map(({ label, value, icon, color }) => (
            <div key={label} className="bg-white rounded-xl border border-slate-100 px-4 py-3 flex items-center gap-3">
              <span className={cn("opacity-60", color)}>{icon}</span>
              <div>
                <p className="text-[11px] text-slate-400">{label}</p>
                <p className={cn("text-xl font-semibold", color)}>{value}</p>
              </div>
            </div>
          ))}
        </div>
 
        {/* FILTER + SEARCH */}
        <div className="px-6 pb-3 flex items-center gap-3 flex-wrap">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
            <Input
              placeholder="Qidirish..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="pl-8 h-9 w-56 text-sm border-slate-200"
            />
          </div>
          <Select value={filterRole} onValueChange={v => setFilterRole(v as "all" | Role)}>
            <SelectTrigger className="w-44 h-9 text-sm border-slate-200">
              <SelectValue placeholder="Barcha rollar" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Barcha rollar</SelectItem>
              {ROLES.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={filterStatus} onValueChange={v => setFilterStatus(v as "all" | "active" | "inactive")}>
            <SelectTrigger className="w-36 h-9 text-sm border-slate-200">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Barchasi</SelectItem>
              <SelectItem value="active">Faol</SelectItem>
              <SelectItem value="inactive">Nofaol</SelectItem>
            </SelectContent>
          </Select>
        </div>
 
        {/* JADVAL */}
        <div className="flex-1 overflow-auto px-6 pb-6">
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm" style={{ tableLayout: "fixed" }}>
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200">
                  <th className="px-4 py-3 text-left text-[11px] font-semibold text-slate-400 uppercase tracking-wide">Xodim</th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold text-slate-400 uppercase tracking-wide w-32">Lavozim</th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold text-slate-400 uppercase tracking-wide w-32">Rol</th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold text-slate-400 uppercase tracking-wide w-44">Email</th>
                  <th className="px-4 py-3 text-center text-[11px] font-semibold text-slate-400 uppercase tracking-wide w-20">Holat</th>
                  <th className="px-4 py-3 text-center text-[11px] font-semibold text-slate-400 uppercase tracking-wide w-24">Ruxsatlar</th>
                  {isSuperAdmin && (
                    <th className="px-4 py-3 text-right text-[11px] font-semibold text-slate-400 uppercase tracking-wide w-24">Amallar</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={isSuperAdmin ? 7 : 6} className="text-center py-12 text-slate-400 text-sm">
                      Foydalanuvchilar topilmadi
                    </td>
                  </tr>
                ) : (
                  filtered.map((member) => {
                    const m = member as StaffMember;
                    const permCount = Object.values(m.permissions ?? {}).filter(v => Array.isArray(v) && v.length > 0).length;
                    return (
                      <tr key={m.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-800 text-sm">
                            {m.firstName} {m.lastName}
                          </p>
                          <p className="text-[11px] text-slate-400 mt-0.5">{m.phone ?? ""}</p>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">{m.position ?? "—"}</td>
                        <td className="px-4 py-3"><RoleBadge role={m.role} /></td>
                        <td className="px-4 py-3 text-xs text-slate-500 truncate">
                          {m.email || <span className="text-slate-300">—</span>}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={cn(
                            "text-[11px] px-2 py-0.5 rounded-full font-medium",
                            (m.status ?? "active") === "active"
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-slate-100 text-slate-400"
                          )}>
                            {(m.status ?? "active") === "active" ? "Faol" : "Nofaol"}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className="text-[11px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded-full font-medium">
                            {permCount}/{ALL_MODULES.length} modul
                          </span>
                        </td>
                        {isSuperAdmin && (
                          <td className="px-4 py-3 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                variant="ghost" size="icon"
                                onClick={() => openEdit(m)}
                                className="w-7 h-7 text-slate-400 hover:text-blue-600"
                                title="Tahrirlash"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                variant="ghost" size="icon"
                                onClick={() => setDeleteConfirm(m.id)}
                                className="w-7 h-7 text-slate-400 hover:text-rose-600"
                                title="O'chirish"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            <div className="border-t border-slate-100 px-4 py-2 bg-slate-50 flex items-center gap-4 text-xs text-slate-500">
              Jami: {filtered.length} ta foydalanuvchi ko&apos;rsatilmoqda
            </div>
          </div>
        </div>
      </main>
 
      {/* FOYDALANUVCHI QO'SHISH/TAHRIRLASH MODALI */}
      <Dialog open={isModalOpen} onOpenChange={closeModal}>
        <DialogContent className="max-w-4xl p-0 overflow-hidden max-h-[90vh] flex flex-col">
          <DialogHeader className="px-6 py-4 border-b bg-slate-50 shrink-0">
            <DialogTitle className="flex items-center gap-2 text-base shrink-0">
              <UserCog className="w-5 h-5 text-blue-600" />
              {editingId ? "Foydalanuvchini tahrirlash" : "Yangi foydalanuvchi qo'shish"}
            </DialogTitle>
          </DialogHeader>
 
          <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-1 flex flex-col overflow-hidden">
            <TabsList className="shrink-0 justify-start rounded-none border-b bg-white px-6">
              <TabsTrigger value="main" className="data-[state=active]:border-blue-600 data-[state=active]:text-blue-600 rounded-none border-b-2 border-transparent pb-3 pt-3 text-xs">
                Asosiy ma&apos;lumotlar
              </TabsTrigger>
              <TabsTrigger value="permissions" className="data-[state=active]:border-blue-600 data-[state=active]:text-blue-600 rounded-none border-b-2 border-transparent pb-3 pt-3 text-xs">
                Ruxsatlar tarmog&apos;i
              </TabsTrigger>
            </TabsList>
 
            {/* Asosiy ma'lumotlar */}
            <TabsContent value="main" className="flex-1 overflow-y-auto p-6 m-0">
              <div className="grid grid-cols-3 gap-x-5 gap-y-4">
                <div className="col-span-3 pb-1 border-b">
                  <h3 className="text-sm font-semibold text-slate-800">Shaxsiy ma&apos;lumotlar</h3>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-500">Ism *</Label>
                  <Input
                    value={formData.firstName}
                    onChange={e => setFormData(p => ({ ...p, firstName: e.target.value }))}
                    placeholder="Anvar"
                    className="h-9 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-500">Familiya *</Label>
                  <Input
                    value={formData.lastName}
                    onChange={e => setFormData(p => ({ ...p, lastName: e.target.value }))}
                    placeholder="Usmonov"
                    className="h-9 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-500">Telefon</Label>
                  <Input
                    value={formData.phone}
                    onChange={e => setFormData(p => ({ ...p, phone: e.target.value }))}
                    placeholder="+998 90 ..."
                    className="h-9 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-500">Lavozim</Label>
                  <Input
                    value={formData.position}
                    onChange={e => setFormData(p => ({ ...p, position: e.target.value }))}
                    placeholder="Katta sotuvchi"
                    className="h-9 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-500">Rol *</Label>
                  <Select value={formData.role} onValueChange={handleRoleChange}>
                    <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {ROLES.map(r => (
                        <SelectItem key={r} value={r}>{r}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-500">Holat</Label>
                  <Select value={formData.status} onValueChange={v => setFormData(p => ({ ...p, status: v as "active" | "inactive" }))}>
                    <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="active">Faol</SelectItem>
                      <SelectItem value="inactive">Nofaol</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
 
                {/* Login bo'limi - faqat yangi user uchun */}
                {!editingId && (
                  <>
                    <div className="col-span-3 mt-4 pb-1 border-b">
                      <h3 className="text-sm font-semibold text-slate-800">Tizimga kirish ma&apos;lumotlari</h3>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-slate-500">{companyId ? "Login *" : "Email (Login) *"}</Label>
                      <Input
                        type={companyId ? "text" : "email"}
                        value={formData.email}
                        onChange={e => setFormData(p => ({ ...p, email: e.target.value }))}
                        placeholder={companyId ? "anvar" : "anvar@ombor.uz"}
                        className="h-9 text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-slate-500">Parol *</Label>
                      <div className="relative">
                        <Input
                          type={showPass ? "text" : "password"}
                          value={password}
                          onChange={e => setPassword(e.target.value)}
                          placeholder="******"
                          className="h-9 text-sm pr-8"
                        />
                        <Button
                          variant="ghost" size="icon"
                          onClick={() => setShowPass(!showPass)}
                          className="absolute right-0 top-0 h-9 w-8 text-slate-400"
                        >
                          {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </Button>
                      </div>
                    </div>
                  </>
                )}
 
                {/* Edit paytida email ko'rsatish (o'zgarmaydi) */}
                {editingId && (
                  <>
                    <div className="col-span-3 mt-4 pb-1 border-b">
                      <h3 className="text-sm font-semibold text-slate-800">Login ma&apos;lumotlari</h3>
                    </div>
                    <div className="col-span-2 space-y-1">
                      <Label className="text-xs text-slate-500">Email (Login)</Label>
                      <Input
                        value={formData.email}
                        disabled
                        className="h-9 text-sm bg-slate-50 text-slate-400"
                      />
                    </div>
                    <div className="col-span-3 flex items-center gap-2 bg-blue-50 border border-blue-100 p-3 rounded-lg text-blue-700 mt-1">
                      <KeyRound className="w-5 h-5 shrink-0" />
                      <div className="text-xs">
                        <p className="font-semibold">Parolni yangilash</p>
                        <p className="opacity-90">Foydalanuvchi parolini faqat o&apos;zi profil sozlamalaridan yoki &quot;Parolni unutdingizmi?&quot; orqali tiklashi mumkin.</p>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </TabsContent>
 
            {/* Ruxsatlar */}
            <TabsContent value="permissions" className="flex-1 overflow-y-auto p-0 m-0 bg-slate-50">
              <div className="p-6 space-y-3">
                <div className="bg-amber-50 border border-amber-100 p-3 rounded-lg flex gap-3 text-amber-800 mb-4">
                  <LayoutGrid className="w-5 h-5 shrink-0 mt-0.5" />
                  <div className="text-xs">
                    <p className="font-semibold">Ruxsatlarni sozlang</p>
                    <p className="opacity-90">&quot;{formData.role}&quot; roli uchun ruxsatlar. Har bir modulni alohida sozlashingiz mumkin.</p>
                  </div>
                </div>
 
                {ALL_MODULES.map((module) => {
                  const modulePermissions = safeArray(formData.permissions[module.key]);
                  const allChecked  = MODULE_ACTIONS.every(a => modulePermissions.includes(a));
                  const someChecked = MODULE_ACTIONS.some(a => modulePermissions.includes(a)) && !allChecked;
                  const isExpanded  = expandedModules[module.key];
 
                  return (
                    <div key={module.key} className="bg-white rounded-lg border border-slate-200 overflow-hidden shadow-sm">
                      <div className={cn("px-4 py-2.5 flex items-center gap-3 border-b border-slate-100", isExpanded ? "bg-slate-50/50" : "")}>
                        <Checkbox
                          id={`mod-${module.key}`}
                          checked={allChecked ? true : someChecked ? "indeterminate" : false}
                          onCheckedChange={(checked) => toggleModule(module.key, !!checked)}
                        />
                        <Label htmlFor={`mod-${module.key}`} className="text-sm font-medium text-slate-800 flex-1 cursor-pointer">
                          {module.label}
                        </Label>
                        <div className={cn(
                          "text-[11px] px-2 py-0.5 rounded-full font-medium mr-2",
                          modulePermissions.length > 0 ? "bg-blue-50 text-blue-600" : "bg-slate-100 text-slate-400"
                        )}>
                          {modulePermissions.length} / {MODULE_ACTIONS.length} ruxsat
                        </div>
                        <Button
                          variant="ghost" size="icon"
                          onClick={() => setExpandedModules(p => ({ ...p, [module.key]: !isExpanded }))}
                          className="w-8 h-8 text-slate-400"
                        >
                          {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        </Button>
                      </div>
                      {isExpanded && (
                        <div className="px-4 py-3 grid grid-cols-4 gap-4 bg-white">
                          {MODULE_ACTIONS.map((action) => {
                            const id = `perm-${module.key}-${action}`;
                            return (
                              <div key={action} className="flex items-center gap-2.5">
                                <Checkbox
                                  id={id}
                                  checked={modulePermissions.includes(action)}
                                  onCheckedChange={() => toggleAction(module.key, action)}
                                />
                                <Label htmlFor={id} className="text-xs text-slate-600 cursor-pointer">
                                  {ACTION_LABELS[action]}
                                </Label>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </TabsContent>
          </Tabs>
 
          <DialogFooter className="px-6 py-3 border-t bg-slate-50 shrink-0">
            <Button variant="outline" size="sm" onClick={closeModal} disabled={loading}>
              Bekor qilish
            </Button>
            <Button
              size="sm"
              onClick={handleSubmit}
              disabled={loading}
              className="bg-blue-600 hover:bg-blue-700 text-white gap-1.5 min-w-[100px]"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              {editingId ? "Yangilash" : "Saqlash"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
 
      {/* O'chirishni tasdiqlash */}
      <Dialog open={!!deleteConfirm} onOpenChange={() => setDeleteConfirm(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600">
              <Trash2 className="w-5 h-5" />
              O&apos;chirishni tasdiqlang
            </DialogTitle>
          </DialogHeader>
          <div className="py-2 text-sm text-slate-600">
            Haqiqatan ham ushbu foydalanuvchini tizimdan o&apos;chirib tashlamoqchimisiz? Bu amalni ortga qaytarib bo&apos;lmaydi.
          </div>
          <DialogFooter className="mt-4 gap-2">
            <Button variant="outline" size="sm" onClick={() => setDeleteConfirm(null)}>Bekor qilish</Button>
            <Button variant="destructive" size="sm" onClick={() => deleteConfirm && handleDelete(deleteConfirm)}>
              O&apos;chirish
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
 
