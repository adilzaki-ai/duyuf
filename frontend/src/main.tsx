import "@fontsource/ibm-plex-sans-arabic/400.css";
import "@fontsource/ibm-plex-sans-arabic/500.css";
import "@fontsource/ibm-plex-sans-arabic/600.css";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./design/global.css";

const el = document.getElementById("root")!;
const root = createRoot(el);
const show = (node: ReactNode) => root.render(<StrictMode>{node}</StrictMode>);

/*
 * Two apps in one build. /r is Rafeeq, the pilgrim's page: loaded on its own so
 * a phone on a weak signal downloads none of the staff screens. Everything
 * else is the staff app. The demo build lives at one address it does not own,
 * so there a card after the # (#rfq_…), or data-app="rafeeq" on the page,
 * opens Rafeeq, and a card link pressed in the staff app switches to it.
 */
const path = location.pathname.slice(import.meta.env.BASE_URL.length - 1);
const isRafeeq = () => /^\/r\/?$/.test(path) || location.hash.startsWith("#rfq_") || el.dataset.app === "rafeeq";
/* /w: the page a person opens from a request to cover a shift (#wk_…) */
const isWork = () => /^\/w\/?$/.test(path) || location.hash.startsWith("#wk_") || el.dataset.app === "work";
/* /m: a Mutawif's own page (#mw_…), or the page the QR code on their badge opens (#mv_…) */
const isMutawif = () => /^\/m\/?$/.test(path) || /^#m[wv]_/.test(location.hash) || el.dataset.app === "mutawif";

let showing: "rafeeq" | "work" | "mutawif" | "staff" | null = null;
function open() {
  const want = isWork() ? "work" : isMutawif() ? "mutawif" : isRafeeq() ? "rafeeq" : "staff";
  if (want === showing) return;
  showing = want;
  if (want === "rafeeq") void import("./rafeeq/RafeeqApp").then(({ RafeeqApp }) => show(<RafeeqApp />));
  else if (want === "work") void import("./work/WorkApp").then(({ WorkApp }) => show(<WorkApp />));
  else if (want === "mutawif") void import("./mutawif/MutawifApp").then(({ MutawifApp }) => show(<MutawifApp />));
  else void import("./app/App").then(({ App }) => show(<App />));
}
open();
if (import.meta.env.VITE_ROUTER === "hash") window.addEventListener("hashchange", open);
