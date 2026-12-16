import { useState } from "react";
import { Moon, Sun } from "lucide-react";

// Claro é o padrão; a escolha fica salva no navegador (o index.html aplica antes de pintar).
export function ThemeSwitch() {
  const [dark, setDark] = useState(() => document.documentElement.getAttribute("data-theme") === "dark");

  function toggle() {
    const next = !dark;
    setDark(next);
    if (next) document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
    try { localStorage.setItem("limo_site_theme", next ? "dark" : "light"); } catch {}
  }

  return (
    <button type="button" className="theme-switch" onClick={toggle} title={dark ? "Tema claro" : "Tema escuro"} aria-label={dark ? "Usar tema claro" : "Usar tema escuro"}>
      {dark ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
}
