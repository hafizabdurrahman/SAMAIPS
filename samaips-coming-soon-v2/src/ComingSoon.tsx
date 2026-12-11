import { useEffect, useRef, useState } from "react";

type Theme = "light" | "dark";
type Panel = "services" | "contact" | null;

const SERVICES = [
  { title: "Platforms", items: ["Custom-coded websites", "WordPress", "Blogger", "Shopify"] },
  { title: "Stacks", items: ["PHP", "MERN stack"] },
  { title: "Services", items: ["Landing pages", "Maintenance", "Other web services"] },
];

function Cursor() {
  const dot = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = dot.current;
    if (!el || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;

    let x = 0, y = 0, cx = 0, cy = 0, frame = 0, visible = false;
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      x = e.clientX;
      y = e.clientY;
      if (!visible) { cx = x; cy = y; visible = true; }
      el.style.opacity = "1";
      document.documentElement.classList.add("has-cursor");
    };
    const leave = () => { visible = false; el.style.opacity = "0"; };
    const tick = () => {
      cx += (x - cx) * 0.25;
      cy += (y - cy) * 0.25;
      el.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;
      frame = requestAnimationFrame(tick);
    };

    window.addEventListener("pointermove", move);
    document.documentElement.addEventListener("pointerleave", leave);
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", leave);
      document.documentElement.classList.remove("has-cursor");
    };
  }, []);

  return <div ref={dot} className="cursor" aria-hidden="true" />;
}

export default function ComingSoon() {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light"
  );
  const [loading, setLoading] = useState(true);
  const [panel, setPanel] = useState<Panel>(null);
  const page = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("theme", theme); } catch { /* storage unavailable */ }
  }, [theme]);

  useEffect(() => {
    const timer = setTimeout(() => setLoading(false), 1200);
    return () => clearTimeout(timer);
  }, []);

  // While a panel is open: lock the page behind it and close on Escape
  useEffect(() => {
    if (!panel) return;
    const opener = document.activeElement as HTMLElement | null;
    const behind = page.current;
    if (behind) behind.inert = true;
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPanel(null);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (behind) behind.inert = false;
      opener?.focus();
    };
  }, [panel]);

  return (
    <>
      <Cursor />

      {loading && (
        <div role="status" aria-label="Loading" className="fixed inset-0 z-50 grid place-items-center bg-bg">
          <div className="loader-bar" />
        </div>
      )}

      <div ref={page} className="page">
        <header className="flex items-center justify-end">
          <button type="button" className="btn" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
            {theme === "dark" ? "Light mode" : "Dark mode"}
          </button>
        </header>

        <main className="grid place-items-center text-center">
          <h1 className="soon font-display">
            <span className="eyebrow font-script text-accent">Coming </span>
            <span className="glitch" data-text="Soon">Soon</span>
          </h1>
        </main>

        <footer className="flex items-center justify-center gap-3">
          <button type="button" className="btn" onClick={() => setPanel("services")}>Our services</button>
          <button type="button" className="btn" onClick={() => setPanel("contact")}>Contact us</button>
        </footer>
      </div>

      {panel && (
        <div className="fixed inset-0 z-40 grid place-items-center bg-black/60 p-5" onClick={() => setPanel(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="panel-title"
            className="max-h-full w-full max-w-lg overflow-y-auto rounded-3xl border border-line bg-bg p-6 sm:p-8"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4">
              <h2 id="panel-title" className="font-heading text-3xl font-semibold">
                {panel === "services" ? "Our services" : "Contact us"}
              </h2>
              <button ref={closeBtn} type="button" className="btn" onClick={() => setPanel(null)}>Close</button>
            </div>

            {panel === "services" ? (
              <div className="mt-6 grid gap-5 sm:grid-cols-3">
                {SERVICES.map((group) => (
                  <div key={group.title}>
                    <h3 className="font-heading text-xl text-accent">{group.title}</h3>
                    <ul className="mt-2 space-y-1 text-sm text-muted">
                      {group.items.map((item) => <li key={item}>{item}</li>)}
                    </ul>
                  </div>
                ))}
              </div>
            ) : (
              <div className="mt-6 space-y-3">
                <p className="font-bold">HafizabdurRahman</p>
                <p>
                  WhatsApp:{" "}
                  <a className="link underline" href="https://wa.me/923088215570" target="_blank" rel="noopener noreferrer">
                    +92 308 8215570
                  </a>
                </p>
                <p>
                  Email: <a className="link underline" href="mailto:support@samaips.com">support@samaips.com</a>
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
