/**
 * The few sentences shown when the app itself does not run: the start-up error screen (boot-guard.ts)
 * and the notice inside another site's frame (frame-guard.ts). Neither can use i18next, so each
 * language's text is here, worded as its catalogue (src/locales/<lng>/common.json) words the same
 * things. TypeScript requires an entry for every interface language. Dependency-free on purpose.
 */
import { browserLanguages, type LocaleCode, preferredLocale } from "./locales";
import { readPreference } from "./preferences";

export interface EarlyText {
  /** The start-up error screen's title. */
  notStarted: string;
  /** The notice inside another site's frame. */
  framed: string;
  /** Its link, which opens the app in a tab of its own. */
  openInTab: string;
}

export const EARLY_TEXT: Record<LocaleCode, EarlyText> = {
  en: { notStarted: "MoleculeForge could not start", framed: "MoleculeForge cannot run inside another page.", openInTab: "Open MoleculeForge in its own tab" },
  th: { notStarted: "MoleculeForge เริ่มทำงานไม่ได้", framed: "MoleculeForge ทำงานภายในหน้าเว็บอื่นไม่ได้", openInTab: "เปิด MoleculeForge ในแท็บใหม่" },
  "zh-Hans": { notStarted: "MoleculeForge 无法启动", framed: "MoleculeForge 无法在其他网页中运行。", openInTab: "在新标签页中打开 MoleculeForge" },
  ja: { notStarted: "MoleculeForgeを起動できませんでした", framed: "MoleculeForgeは他のページの中では実行できません。", openInTab: "MoleculeForgeを新しいタブで開く" },
  ko: { notStarted: "MoleculeForge를 시작할 수 없습니다", framed: "MoleculeForge는 다른 페이지 안에서 실행할 수 없습니다.", openInTab: "새 탭에서 MoleculeForge 열기" },
  es: { notStarted: "MoleculeForge no pudo iniciarse", framed: "MoleculeForge no puede ejecutarse dentro de otra página.", openInTab: "Abrir MoleculeForge en una pestaña nueva" },
  fr: { notStarted: "MoleculeForge n'a pas pu démarrer", framed: "MoleculeForge ne peut pas fonctionner à l'intérieur d'une autre page.", openInTab: "Ouvrir MoleculeForge dans un nouvel onglet" },
  de: { notStarted: "MoleculeForge konnte nicht gestartet werden", framed: "MoleculeForge kann nicht innerhalb einer anderen Seite ausgeführt werden.", openInTab: "MoleculeForge in einem eigenen Tab öffnen" },
  "pt-BR": { notStarted: "Não foi possível iniciar o MoleculeForge", framed: "O MoleculeForge não pode ser executado dentro de outra página.", openInTab: "Abrir o MoleculeForge em uma nova aba" },
  ru: { notStarted: "Не удалось запустить MoleculeForge", framed: "MoleculeForge не может работать внутри другой страницы.", openInTab: "Открыть MoleculeForge в отдельной вкладке" },
  vi: { notStarted: "Không khởi động được MoleculeForge", framed: "MoleculeForge không thể chạy bên trong một trang khác.", openInTab: "Mở MoleculeForge trong thẻ mới" },
  id: { notStarted: "MoleculeForge tidak dapat dimulai", framed: "MoleculeForge tidak dapat berjalan di dalam halaman lain.", openInTab: "Buka MoleculeForge di tab baru" },
};

/** The early screens' language and text: the language the person chose in the app, else their browser's, else English. */
export function earlyText(): EarlyText & { lang: LocaleCode } {
  const lang = preferredLocale(readPreference("locale"), browserLanguages());
  return { lang, ...EARLY_TEXT[lang] };
}
