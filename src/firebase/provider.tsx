
'use client';

import React, { DependencyList, createContext, useContext, ReactNode, useMemo, useState, useEffect } from 'react';
import { FirebaseApp } from 'firebase/app';
import { Firestore, doc, onSnapshot, updateDoc, Timestamp } from 'firebase/firestore';
import { Auth, User, onAuthStateChanged } from 'firebase/auth';
import { FirebaseErrorListener } from '@/components/FirebaseErrorListener'
import { usePathname, useRouter } from 'next/navigation';
import { companyIdFromAuthEmail } from '@/lib/tenancy';

interface FirebaseProviderProps {
  children: ReactNode;
  firebaseApp: FirebaseApp;
  firestore: Firestore;
  auth: Auth;
}

interface UserAuthState {
  user: User | null;
  role: string | null;
  assignedWarehouseId: string | null;
  companyId: string | null;
  subscriptionExpired: boolean;
  subscriptionChecked: boolean;
  isUserLoading: boolean;
  userError: Error | null;
}

export interface FirebaseContextState {
  areServicesAvailable: boolean;
  firebaseApp: FirebaseApp | null;
  firestore: Firestore | null;
  auth: Auth | null;
  user: User | null;
  role: string | null;
  assignedWarehouseId: string | null;
  companyId: string | null;
  subscriptionExpired: boolean;
  subscriptionChecked: boolean;
  isUserLoading: boolean;
  userError: Error | null;
}

export interface FirebaseServicesAndUser {
  firebaseApp: FirebaseApp;
  firestore: Firestore;
  auth: Auth;
  user: User | null;
  role: string | null;
  assignedWarehouseId: string | null;
  companyId: string | null;
  subscriptionExpired: boolean;
  subscriptionChecked: boolean;
  isUserLoading: boolean;
  userError: Error | null;
}

export interface UserHookResult {
  user: User | null;
  role: string | null;
  assignedWarehouseId: string | null;
  companyId: string | null;
  subscriptionExpired: boolean;
  subscriptionChecked: boolean;
  isUserLoading: boolean;
  userError: Error | null;
}

export const FirebaseContext = createContext<FirebaseContextState | undefined>(undefined);

const PERMANENT_SUPER_ADMIN = "f2472839@gmail.com";

export const FirebaseProvider: React.FC<FirebaseProviderProps> = ({
  children,
  firebaseApp,
  firestore,
  auth,
}) => {
  const [userAuthState, setUserAuthState] = useState<UserAuthState>({
    user: null,
    role: null,
    assignedWarehouseId: null,
    companyId: null,
    subscriptionExpired: false,
    subscriptionChecked: false,
    isUserLoading: true,
    userError: null,
  });

  useEffect(() => {
    if (!auth) {
      setUserAuthState(prev => ({ ...prev, isUserLoading: false, subscriptionChecked: true }));
      return;
    }

    let unsubscribeUser: (() => void) | undefined;
    let unsubscribeAdmin: (() => void) | undefined;
    let unsubscribeCompany: (() => void) | undefined;
    let companyExpiryTimeout: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = onAuthStateChanged(
      auth,
      (firebaseUser) => {
        unsubscribeUser?.();
        unsubscribeAdmin?.();
        unsubscribeCompany?.();
        if (companyExpiryTimeout) clearTimeout(companyExpiryTimeout);
        unsubscribeUser = undefined;
        unsubscribeAdmin = undefined;
        unsubscribeCompany = undefined;
        if (firebaseUser) {
          const isPermanentAdmin = firebaseUser.email === PERMANENT_SUPER_ADMIN;
          const authenticatedCompanyId = isPermanentAdmin ? null : companyIdFromAuthEmail(firebaseUser.email);
          
          setUserAuthState({
            user: firebaseUser,
            role: isPermanentAdmin ? "Super Admin" : "Omborchi",
            assignedWarehouseId: null,
            companyId: authenticatedCompanyId,
            subscriptionExpired: !!authenticatedCompanyId,
            // Korxona foydalanuvchisi uchun obuna hali tekshirilmagan (company doc o'qilgach true bo'ladi)
            subscriptionChecked: !authenticatedCompanyId,
            isUserLoading: false,
            userError: null
          });

          // Real-time role and warehouse syncing
          const userRef = authenticatedCompanyId
            ? doc(firestore, "companies", authenticatedCompanyId, "users", firebaseUser.uid)
            : doc(firestore, "users", firebaseUser.uid);

          unsubscribeUser = onSnapshot(userRef, (uDoc) => {
            if (!uDoc.exists()) {
              setUserAuthState(prev => ({
                ...prev,
                userError: new Error(
                  "Kompaniya foydalanuvchi profili topilmadi. Super Admin profilni tiklashi kerak."
                ),
                subscriptionExpired: !!authenticatedCompanyId,
                subscriptionChecked: true,
              }));
              return;
            }

            setUserAuthState(prev => ({ ...prev, userError: null }));
            const uData = uDoc.data();
            setUserAuthState(prev => ({
              ...prev,
              role: isPermanentAdmin ? "Super Admin" : (uData.role || "Omborchi"),
              assignedWarehouseId: uData.assignedWarehouseId || null,
              companyId: authenticatedCompanyId,
            }));
            if (authenticatedCompanyId && uData.status === "inactive") {
              unsubscribeCompany?.();
              unsubscribeCompany = undefined;
              if (companyExpiryTimeout) clearTimeout(companyExpiryTimeout);
              companyExpiryTimeout = undefined;
              setUserAuthState(prev => ({
                ...prev,
                subscriptionExpired: true,
                subscriptionChecked: true,
                userError: new Error("Hisobingiz o‘chirib qo‘yilgan. Super Admin bilan bog‘laning."),
              }));
              return;
            }
            const lastSeen = uData.lastSeenAt?.toDate?.();
            if (!lastSeen || Date.now() - lastSeen.getTime() > 24 * 60 * 60 * 1000) {
              updateDoc(userRef, { lastSeenAt: Timestamp.now() }).catch((error) => {
                console.error("Failed to update user activity timestamp:", error);
              });
            }

            if (authenticatedCompanyId) {
              setUserAuthState(prev => ({ ...prev, subscriptionExpired: true }));
              unsubscribeCompany?.();
              unsubscribeCompany = onSnapshot(
                doc(firestore, "companies", authenticatedCompanyId),
                (companySnapshot) => {
                  const companyData = companySnapshot.data();

                  const status = companyData?.subscriptionStatus;
                  const end =
                    toDateSafe(companyData?.subscriptionEndsAt) ??
                    toDateSafe(companyData?.expires_at);

                  const statusOk = status === "active" || status === "trial";

                  const expired =
                    !companySnapshot.exists() ||
                    companyData?.companyStatus === "inactive" ||
                    !statusOk ||
                    !end ||
                    end.getTime() <= Date.now();

                  if (companyExpiryTimeout) clearTimeout(companyExpiryTimeout);

                  if (!expired && end) {
                    companyExpiryTimeout = setTimeout(
                      () => setUserAuthState(prev => ({ ...prev, subscriptionExpired: true })),
                      end.getTime() - Date.now()
                    );
                  }

                  setUserAuthState(prev => ({
                    ...prev,
                    subscriptionExpired: expired,
                    subscriptionChecked: true,
                    userError: companyData?.companyStatus === "inactive"
                      ? new Error("Kompaniya o‘chirib qo‘yilgan. Super Admin bilan bog‘laning.")
                      : null,
                  }));
                },
                (error) => {
                  setUserAuthState(prev => ({ ...prev, userError: error, subscriptionChecked: true }));
                }
              );
            }
            // Super Admin faqat PERMANENT_SUPER_ADMIN email orqali aniqlanadi
            // (Firestore rules va server bilan bir xil). Boshqa yo'l yo'q.
          }, (error) => {
            setUserAuthState(prev => ({
              ...prev,
              userError: error,
              subscriptionExpired: !!authenticatedCompanyId,
              subscriptionChecked: true,
            }));
          });
        } else {
          setUserAuthState({ user: null, role: null, assignedWarehouseId: null, companyId: null, subscriptionExpired: false, subscriptionChecked: true, isUserLoading: false, userError: null });
        }
      },
      (error) => {
        setUserAuthState({ user: null, role: null, assignedWarehouseId: null, companyId: null, subscriptionExpired: false, subscriptionChecked: true, isUserLoading: false, userError: error });
      }
    );
    return () => {
      unsubscribe();
      unsubscribeUser?.();
      unsubscribeAdmin?.();
      unsubscribeCompany?.();
      if (companyExpiryTimeout) clearTimeout(companyExpiryTimeout);
    };
  }, [auth, firestore]);

  const contextValue = useMemo((): FirebaseContextState => {
    const servicesAvailable = !!(firebaseApp && firestore && auth);
    return {
      areServicesAvailable: servicesAvailable,
      firebaseApp: servicesAvailable ? firebaseApp : null,
      firestore: servicesAvailable ? firestore : null,
      auth: servicesAvailable ? auth : null,
      user: userAuthState.user,
      role: userAuthState.role,
      assignedWarehouseId: userAuthState.assignedWarehouseId,
      companyId: userAuthState.companyId,
      subscriptionExpired: userAuthState.subscriptionExpired,
      subscriptionChecked: userAuthState.subscriptionChecked,
      isUserLoading: userAuthState.isUserLoading,
      userError: userAuthState.userError,
    };
  }, [firebaseApp, firestore, auth, userAuthState]);

  return (
    <FirebaseContext.Provider value={contextValue}>
      <FirebaseErrorListener />
      {children}
    </FirebaseContext.Provider>
  );
};

export const useFirebase = (): FirebaseServicesAndUser => {
  const context = useContext(FirebaseContext);
  if (context === undefined) {
    throw new Error('useFirebase must be used within a FirebaseProvider.');
  }
  if (!context.areServicesAvailable || !context.firebaseApp || !context.firestore || !context.auth) {
    throw new Error('Firebase core services not available.');
  }
  return {
    firebaseApp: context.firebaseApp,
    firestore: context.firestore,
    auth: context.auth,
    user: context.user,
    role: context.role,
    assignedWarehouseId: context.assignedWarehouseId,
    companyId: context.companyId,
    subscriptionExpired: context.subscriptionExpired,
    subscriptionChecked: context.subscriptionChecked,
    isUserLoading: context.isUserLoading,
    userError: context.userError,
  };
};

export const useAuth = (): Auth => useFirebase().auth;
export const useFirestore = (): Firestore => useFirebase().firestore;
export const useFirebaseApp = (): FirebaseApp => useFirebase().firebaseApp;

export function useMemoFirebase<T>(factory: () => T, deps: DependencyList): T & {__memo?: boolean} {
  const memoized = useMemo(factory, deps);
  if(typeof memoized !== 'object' || memoized === null) return memoized as any;
  (memoized as any).__memo = true;
  return memoized as any;
}

export const useUser = (): UserHookResult => {
  const { user, role, assignedWarehouseId, companyId, subscriptionExpired, subscriptionChecked, isUserLoading, userError } = useFirebase();
  return { user, role, assignedWarehouseId, companyId, subscriptionExpired, subscriptionChecked, isUserLoading, userError };
};

function toDateSafe(value: any): Date | null {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

export function SubscriptionGate({ children }: { children: ReactNode }) {
  const { user, companyId, subscriptionExpired, subscriptionChecked, isUserLoading } = useFirebase();
  const pathname = usePathname();
  const router = useRouter();

  // Korxona foydalanuvchisi uchun obuna holati hali o'qilmagan bo'lsa — "tekshirilyapti"
  const checking = !!companyId && !subscriptionChecked;

  useEffect(() => {
    if (isUserLoading || checking) return;
    if (user && companyId && subscriptionExpired && pathname !== "/subscription-required") {
      router.replace("/subscription-required");
    }
    if (user && companyId && !subscriptionExpired && pathname === "/subscription-required") {
      router.replace("/");
    }
  }, [checking, companyId, isUserLoading, pathname, router, subscriptionExpired, user]);

  // Obuna aniqlanmaguncha spinner — "Obuna faol emas" sahifasi chaqnab o'tmasligi uchun
  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="w-10 h-10 border-[3px] border-primary/20 border-t-primary rounded-full animate-spin"></div>
      </div>
    );
  }

  if (companyId && subscriptionExpired && pathname !== "/subscription-required") return null;
  return <>{children}</>;
}
