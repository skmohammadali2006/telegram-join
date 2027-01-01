import { AdminPage } from "./pages/AdminPage";
import { LandingPage } from "./pages/LandingPage";

function isAdminPath(): boolean {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  return path === "/admin" || path.endsWith("/admin");
}

export default function App() {
  return isAdminPath() ? <AdminPage /> : <LandingPage />;
}
