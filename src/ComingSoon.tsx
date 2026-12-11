import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { FaWhatsapp } from "react-icons/fa6";
import { FiArrowUpRight, FiDownload, FiGrid, FiMail, FiX } from "react-icons/fi";
import cardImage from "./assets/card.jpg";
import Water from "./Water";

type Theme = "light" | "dark";

const WORD = "SOON".split("");
const STEPS = [1, 7, 10, 23, 24, 25, 45, 75, 99, 100];
const SERVICES = [
  { title: "Platforms", items: ["Custom-coded websites", "WordPress", "Blogger", "Shopify"] },
  { title: "Stacks", items: ["PHP", "MERN stack"] },
  { title: "Services", items: ["Landing pages", "Maintenance", "Other web services"] },
];
const CONTACTS = [
  { label: "WhatsApp", value: "+92 308 8215570", href: "https://wa.me/923088215570", Icon: FaWhatsapp, external: true },
  { label: "Email", value: "support@samaips.com", href: "mailto:support@samaips.com", Icon: FiMail, external: false },
];

function Loader({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState(0);
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    const last = step === STEPS.length - 1;
    const timer = setTimeout(() => (last ? setExiting(true) : setStep(step + 1)), last ? 500 : 220);
    return () => clearTimeout(timer);
  }, [step]);

  return (
    <div
      role="status"
      aria-label="Loading"
      className={`loader fixed inset-0 z-50 bg-bg ${exiting ? "is-exiting" : ""}`}
      onTransitionEnd={(event) => {
        if (exiting && event.target === event.currentTarget && event.propertyName === "transform") onDone();
      }}
    >
      <div className="h-1 bg-fg transition-[width] duration-200" style={{ width: `${STEPS[step]}%` }} />
      <div className="count font-display">{STEPS[step]}%</div>
    </div>
  );
}

function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light"
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // Follow the device theme until the visitor chooses one
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      try { if (localStorage.getItem("theme-choice")) return; } catch { /* storage unavailable */ }
      setTheme(query.matches ? "dark" : "light");
    };
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  const toggle = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try { localStorage.setItem("theme-choice", next); } catch { /* storage unavailable */ }
  };

  return (
    <button type="button" role="switch" aria-checked={theme === "dark"} aria-label="Dark theme" className="switch" onClick={toggle}>
      <span className="knob" />
      <svg className="icon sun" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5" />
      </svg>
      <svg className="icon moon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z" />
      </svg>
    </button>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const id = useId();
  const closeBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const page = document.querySelector<HTMLElement>(".page");
    if (page) page.inert = true;
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (page) page.inert = false;
      opener?.focus();
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/60 p-5 backdrop-blur-sm" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby={id} className="rise max-h-full w-full max-w-lg overflow-y-auto rounded-3xl border border-line bg-bg p-6 sm:p-8" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-4">
          <h2 id={id} className="font-heading text-3xl font-semibold">{title}</h2>
          <button ref={closeBtn} type="button" className="btn icon-btn" onClick={onClose} aria-label="Close"><FiX aria-hidden /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export default function ComingSoon() {
  const [loading, setLoading] = useState(true);
  const [pageVisible, setPageVisible] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [services, setServices] = useState(false);
  const done = useCallback(() => {
    setLoading(false);
    requestAnimationFrame(() => requestAnimationFrame(() => setPageVisible(true)));
  }, []);
  const reveal = useCallback(() => setRevealed(true), []);
  const close = useCallback(() => setServices(false), []);
  const slot = useRef<HTMLDivElement>(null);
  const letters = useRef<(HTMLSpanElement | null)[]>([]);
  const ghosts = useRef<(SVGTextElement | null)[]>([]);

  return (
    <>
      {loading && <Loader onDone={done} />}

      {!loading && (
        <div className={`page ${pageVisible ? "is-ready" : ""} ${revealed ? "is-revealed" : ""}`}>
          <header className="site-header">
            <button type="button" className="btn" onClick={() => setServices(true)}>
              <FiGrid aria-hidden /> Services
            </button>
            <div className="site-header-actions">
              <a className="btn header-download" href={cardImage} download="samaips-card.jpg" aria-label="Download card">
                <FiDownload aria-hidden />
                Card
              </a>
              <ThemeSwitch />
            </div>
          </header>

          {/* Dashed outline of SOON, drawn on the exact spots the letters start from.
              Each letter's outline fades in only once that letter has left its spot. */}
          <svg className="soon-outline" aria-hidden="true">
            {WORD.map((ch, i) => (
              <text key={i} ref={(el) => { ghosts.current[i] = el; }} className="soon-ghost">{ch}</text>
            ))}
          </svg>
          {WORD.map((ch, i) => (
            <span key={i} ref={(el) => { letters.current[i] = el; }} className="letter font-display" aria-hidden="true">
              {ch}
            </span>
          ))}

          <Water letters={letters} ghosts={ghosts} slot={slot} onSettled={reveal} />

          <main className="stage">
            <h1 className="sr-only">Coming soon</h1>
            <span className="coming font-script" aria-hidden="true">Coming</span>
            <div ref={slot} className="soon-slot" aria-hidden="true" />

            <section aria-labelledby="contact-title" className={`reveal ${revealed ? "is-on" : ""}`} inert={!revealed}>
              <h2 id="contact-title" className="reveal-title">Get in touch</h2>
              <address className="contact-list">
                {CONTACTS.map(({ label, value, href, Icon, external }) => (
                  <a
                    key={label}
                    className="contact-link"
                    href={href}
                    {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                  >
                    <span className="contact-icon"><Icon aria-hidden /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs text-muted">{label}</span>
                      <span className="block truncate font-bold">{value}</span>
                    </span>
                    <FiArrowUpRight className="contact-arrow" aria-hidden />
                  </a>
                ))}
              </address>
            </section>
          </main>
        </div>
      )}

      {services && (
        <Modal title="Our services" onClose={close}>
          <div className="mt-6 grid gap-5 sm:grid-cols-3">
            {SERVICES.map((group) => (
              <div key={group.title}>
                <h3 className="font-heading text-xl">{group.title}</h3>
                <ul className="mt-2 space-y-1 text-sm text-muted">
                  {group.items.map((item) => <li key={item}>{item}</li>)}
                </ul>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}