import { Suspense } from "react";
import PanelShell from "@/modules/shared/ui/PanelShell";
import PanelSession from "@/modules/shared/ui/PanelSession";
import AccessEnded from "@/modules/shared/ui/AccessEnded";
import AppointmentReminderPopup from "@/modules/shared/ui/AppointmentReminderPopup";
import { WhatsAppContactProvider } from "@/modules/shared/ui/WhatsAppContact";
import { getStaffProfile, requirePanelProfile } from "@/lib/auth";
import { getIdleLogoutMinutes } from "@/modules/ayarlar/server/settingsRepository";

// viewport-fit=cover lets the phone menu read env(safe-area-inset-*) and stay clear of the
// iPhone home bar and notch. Set here, not in the root layout, so the login pages are unchanged.
export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

// Wraps every page in the (panel) group. The parentheses keep "(panel)" out of the URL.
export default function PanelLayout({ children }) {
  return (
    <PanelShell>
      <Suspense fallback={<p className="panel-loading">Yükleniyor…</p>}>
        <PanelAccess>{children}</PanelAccess>
      </Suspense>
    </PanelShell>
  );
}

// Reads the session cookie, so with Cache Components it must sit inside <Suspense>.
// Layouts do not re-run when moving between panel pages; proxy.js checks aal2 on every
// request and RLS protects the data itself, so this check only has to catch a fresh load.
async function PanelAccess({ children }) {
  await requirePanelProfile();

  // An expired internship (access_until in the past) gets a message instead of a redirect: the login page
  // would let the account through again and the two would bounce forever. RLS already returns no data.
  const staff = await getStaffProfile();
  if (!staff) return <AccessEnded />;

  return (
    <>
      <PanelSession
        sessionId={staff.sessionId}
        canViewAccounting={staff.canViewAccounting}
        isAdmin={staff.isAdmin}
        idleLogoutMinutes={await getIdleLogoutMinutes()}
      />
      <WhatsAppContactProvider key={staff.sessionId} sessionId={staff.sessionId}>
        {children}
        <AppointmentReminderPopup />
      </WhatsAppContactProvider>
    </>
  );
}
