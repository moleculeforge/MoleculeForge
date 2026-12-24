/** Signing up, signing in, and getting back in after a forgotten password. */
import { Eye, EyeOff } from "lucide-react";
import { type InputHTMLAttributes, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/design-system/overlays";
import { Button, cx, inputClass } from "@/design-system/primitives";
import { type OAuthProvider, type Session } from "@shared/api.ts";
import { checkHandle, cleanEmail, cleanText, MAX_SCHOOL, PASSWORD_MAX, PASSWORD_MIN, passwordOk } from "@shared/identity.ts";
import { cheer, errorMessage } from "../lib/say";
import { ServiceError } from "../service";
import { type AuthView, lang, openAuth, remote, signedIn, useGame } from "../state/game";

const PROVIDERS: Readonly<Record<OAuthProvider, string>> = { google: "Google", apple: "Apple", microsoft: "Microsoft" };

type FieldName = "handle" | "email" | "password" | "school" | "code" | "identifier";
/** Which field an error is about; anything else is said above the button. */
const FIELD_OF: Readonly<Record<string, FieldName>> = {
  HANDLE_LENGTH: "handle", HANDLE_SCRIPT: "handle", HANDLE_RESERVED: "handle", HANDLE_TAKEN: "handle",
  EMAIL_INVALID: "email", PASSWORD_WEAK: "password", SCHOOL_INVALID: "school", OTP_INVALID: "code", OTP_EXPIRED: "code",
};

function Input({ name, label, hint, problem, action, ...rest }: { name: FieldName; label: string; hint?: string; problem: string | undefined; action?: ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, "name">) {
  const id = `auth-${name}`;
  const note = problem ?? hint;
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm text-ink">{label}</label>
      <span className="relative block">
        <input id={id} aria-invalid={problem !== undefined} aria-describedby={note ? `${id}-note` : undefined} className={cx(inputClass, "h-11 text-md", action !== undefined && "pe-12", problem && "!shadow-[inset_0_0_0_1.5px_hsl(var(--warning))]")} data-testid={id} {...rest} />
        {action && <span className="absolute inset-y-0 end-1 grid place-items-center">{action}</span>}
      </span>
      {note && <p id={`${id}-note`} className={cx("mt-1.5 text-xs leading-4", problem ? "text-warning" : "text-ink-3")} data-testid={problem ? `${id}-problem` : undefined}>{note}</p>}
    </div>
  );
}

function Password({ label, hint, problem, value, onChange, autoComplete }: { label: string; hint?: string; problem: string | undefined; value: string; onChange: (value: string) => void; autoComplete: "new-password" | "current-password" }) {
  const { t } = useTranslation();
  const [shown, setShown] = useState(false);
  return (
    <Input
      name="password" label={label} {...(hint ? { hint } : {})} problem={problem} type={shown ? "text" : "password"} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} maxLength={PASSWORD_MAX} required
      action={<button type="button" className="game-compact grid size-9 place-items-center rounded text-ink-3 hover:text-ink" aria-pressed={shown} aria-label={t("game:auth.showPassword")} onClick={() => setShown(!shown)}>{shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}</button>}
    />
  );
}

/** Move to the first field that needs attention. */
const focusProblem = (form: RefObject<HTMLFormElement>) => window.setTimeout(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());

function Forms({ view }: { view: AuthView }) {
  const { t } = useTranslation();
  const health = useGame((s) => s.health);
  const resetToken = useGame((s) => s.resetToken);
  const [identifier, setIdentifier] = useState("");
  const [handle, setHandle] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [school, setSchool] = useState("");
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<{ field: FieldName | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => setProblem(null), [view]);

  const on = (field: FieldName) => (problem?.field === field ? problem.text : undefined);
  const fail = (error: unknown) => {
    const field = error instanceof ServiceError ? (FIELD_OF[error.code] ?? null) : null;
    setProblem({ field, text: errorMessage(error) });
    if (field) focusProblem(form);
  };
  const run = (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    work().catch(fail).finally(() => setBusy(false));
  };
  const enter = async (session: Session) => {
    await signedIn(session);
    openAuth(null);
    cheer(t("game:auth.welcome", { name: session.profile.handle }));
  };

  const signUp = async () => {
    const name = checkHandle(handle);
    if (!name.ok) throw new ServiceError(`HANDLE_${name.problem}`);
    if (!cleanEmail(email)) throw new ServiceError("EMAIL_INVALID");
    if (!passwordOk(password)) throw new ServiceError("PASSWORD_WEAK");
    if (school.trim() && !cleanText(school, MAX_SCHOOL)) throw new ServiceError("SCHOOL_INVALID");
    await remote()!.signUp({ handle, email, password, ...(school.trim() ? { school } : {}), lang: lang() === "th" ? "TH" : "EN" });
    setCode("");
    openAuth("code");
  };
  const signIn = async () => {
    try {
      await enter(await remote()!.signIn(identifier, password));
    } catch (error) {
      if (!(error instanceof ServiceError) || error.code !== "EMAIL_UNVERIFIED") throw error;
      // The server has just sent a new code to the address of this account.
      setEmail(cleanEmail(identifier) ?? "");
      setCode("");
      openAuth("code");
    }
  };
  const confirm = async () => {
    const digits = code.replace(/\D/g, "");
    if (!cleanEmail(email)) throw new ServiceError("EMAIL_INVALID");
    if (digits.length !== 6) throw new ServiceError("OTP_INVALID");
    await enter(await remote()!.verifyCode(email, digits));
  };
  /** Another code goes out by repeating the step that sent the first one. */
  const resend = async () => {
    if (handle) await remote()!.signUp({ handle, email, password, ...(school.trim() ? { school } : {}), lang: lang() === "th" ? "TH" : "EN" });
    else {
      await remote()!.signIn(identifier, password).catch((error: unknown) => {
        if (!(error instanceof ServiceError) || error.code !== "EMAIL_UNVERIFIED") throw error;
      });
    }
    setCode("");
    cheer(t("game:auth.resent"));
  };
  const forgot = async () => {
    if (!cleanEmail(email)) throw new ServiceError("EMAIL_INVALID");
    await remote()!.forgotPassword(email);
    openAuth("forgotSent");
  };
  const reset = async () => {
    if (!passwordOk(password)) throw new ServiceError("PASSWORD_WEAK");
    await remote()!.resetPassword(resetToken ?? "", password);
    useGame.setState({ resetToken: null });
    setPassword("");
    openAuth("signIn");
    cheer(t("game:auth.resetDone"));
  };

  const SUBMIT: Readonly<Partial<Record<AuthView, { label: string; work: () => Promise<unknown> }>>> = {
    signUp: { label: t("game:auth.signUp"), work: signUp }, code: { label: t("game:auth.confirm"), work: confirm }, signIn: { label: t("game:auth.signIn"), work: signIn },
    forgot: { label: t("game:auth.sendLink"), work: forgot }, reset: { label: t("game:auth.savePassword"), work: reset },
  };
  const submit = SUBMIT[view];
  const link = "text-sm text-accent underline-offset-4 hover:underline";
  const emailField = (hint?: string) => <Input name="email" type="email" label={t("game:auth.email")} {...(hint ? { hint } : {})} problem={on("email")} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" inputMode="email" maxLength={254} required />;
  // Everything but signing in with a password needs the server to be able to send mail.
  const noMail = health !== null && !health.email && (view === "signUp" || view === "forgot");

  return (
    <form
      ref={form}
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (submit && !noMail) run(submit.work);
      }}
      data-testid={`auth-form-${view}`}
    >
      {(view === "signUp" || view === "signIn") && health && health.oauth.length > 0 && (
        <div className="space-y-2">
          {health.oauth.map((p) => <Button key={p} className="h-11 w-full" onClick={() => window.location.assign(remote()!.oauthUrl(p))} data-testid={`oauth-${p}`}>{t("game:auth.with", { provider: PROVIDERS[p] })}</Button>)}
          <p className="pt-1 text-center text-xs text-ink-3">{t("game:auth.or")}</p>
        </div>
      )}
      {noMail ? <p className="text-md leading-6 text-ink-2" data-testid="no-mail">{t("game:error.MAIL_UNAVAILABLE")}</p> : (
        <>
          {view === "signUp" && (
            <>
              <Input name="handle" label={t("game:auth.handle")} hint={t("game:auth.handleHint")} problem={on("handle")} value={handle} onChange={(e) => setHandle(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={48} required />
              {emailField(t("game:auth.emailHint"))}
              <Password label={t("game:auth.password")} hint={t("game:auth.passwordHint", { min: PASSWORD_MIN })} problem={on("password")} value={password} onChange={setPassword} autoComplete="new-password" />
              <Input name="school" label={t("game:auth.schoolOptional")} hint={t("game:auth.schoolHint")} problem={on("school")} value={school} onChange={(e) => setSchool(e.target.value)} autoComplete="organization" maxLength={MAX_SCHOOL} />
            </>
          )}
          {view === "signIn" && (
            <>
              <Input name="identifier" label={t("game:auth.identifier")} problem={on("identifier")} value={identifier} onChange={(e) => setIdentifier(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={254} required />
              <Password label={t("game:auth.password")} problem={on("password")} value={password} onChange={setPassword} autoComplete="current-password" />
            </>
          )}
          {view === "code" && (
            <>
              <p className="text-md leading-6 text-ink-2">{t(email ? "game:auth.codeSent" : "game:auth.codeSentUnknown", { email })}</p>
              {!handle && !cleanEmail(identifier) && emailField()}
              <Input name="code" label={t("game:auth.code")} problem={on("code")} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" inputMode="numeric" maxLength={11} autoFocus required style={{ letterSpacing: "0.4em", fontVariantNumeric: "tabular-nums" }} />
            </>
          )}
          {view === "forgot" && emailField(t("game:auth.forgotHint"))}
          {view === "forgotSent" && <p className="text-md leading-6 text-ink-2" role="status">{t("game:auth.forgotSent", { email })}</p>}
          {view === "reset" && <Password label={t("game:auth.newPassword")} hint={t("game:auth.passwordHint", { min: PASSWORD_MIN })} problem={on("password")} value={password} onChange={setPassword} autoComplete="new-password" />}
        </>
      )}
      <p role="alert" className="text-sm leading-5 text-warning empty:hidden" data-testid="auth-problem">{problem && problem.field === null ? problem.text : ""}</p>
      {submit && !noMail && <Button type="submit" variant="primary" className="h-11 w-full" loading={busy} data-testid="auth-submit">{submit.label}</Button>}
      <div className="flex flex-wrap justify-between gap-x-4 gap-y-2">
        {view === "signUp" && <button type="button" className={link} onClick={() => openAuth("signIn")} data-testid="to-sign-in">{t("game:auth.haveAccount")}</button>}
        {view === "signIn" && <button type="button" className={link} onClick={() => openAuth("signUp")} data-testid="to-sign-up">{t("game:auth.noAccount")}</button>}
        {view === "signIn" && <button type="button" className={link} onClick={() => openAuth("forgot")} data-testid="to-forgot">{t("game:auth.forgot")}</button>}
        {view === "code" && <button type="button" className={link} onClick={() => run(resend)} disabled={busy} data-testid="resend">{t("game:auth.resend")}</button>}
        {(view === "forgot" || view === "forgotSent" || view === "reset") && <button type="button" className={link} onClick={() => openAuth("signIn")} data-testid="back-to-sign-in">{t("game:auth.backToSignIn")}</button>}
      </div>
    </form>
  );
}

export function AuthDialog() {
  const { t } = useTranslation();
  const view = useGame((s) => s.auth);
  // The form keeps what was typed while the player moves between its steps, and forgets it when it closes.
  const [shown, setShown] = useState<AuthView>("signIn");
  useEffect(() => {
    if (view) setShown(view);
  }, [view]);
  const now = view ?? shown;
  return (
    <Dialog open={view !== null} onOpenChange={(open) => !open && openAuth(null)} title={t(`game:auth.title.${now}`)} description={now === "signUp" ? t("game:auth.signUpNote") : undefined} width="sm">
      <Forms view={now} />
    </Dialog>
  );
}
