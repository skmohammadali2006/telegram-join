import { useRef, useState, type FormEvent } from "react";
import { BrandMark } from "../components/Brand";
import {
  ActivityIcon,
  ArrowRightIcon,
  CursorClickIcon,
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  ShieldIcon,
  UsersIcon,
} from "../components/Icons";
import { ApiError, loginAdmin } from "../lib/adminApi";

type Props = {
  onLogin: (token: string, expiresAt: number) => void;
  notice?: string | null;
};

export function AdminLogin({ onLogin, notice }: Props) {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    if (!password) {
      setError("Enter the admin password.");
      inputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const result = await loginAdmin(password);
      setSubmitting(false);
      onLogin(result.token, result.expires_at);
    } catch (caught) {
      setSubmitting(false);
      if (caught instanceof ApiError) {
        setError(caught.message);
        if (caught.code === "invalid_password") {
          setPassword("");
          inputRef.current?.focus();
        }
      } else {
        setError("Couldn't sign in right now. Please try again.");
      }
    }
  };

  return (
    <div className="login">
      <div className="login__backdrop" aria-hidden="true">
        <span className="login__grid" />
        <span className="login__orb login__orb--one" />
        <span className="login__orb login__orb--two" />
      </div>

      <main className="login__shell">
        <aside className="login__story">
          <div className="login__story-glow" aria-hidden="true" />
          <div className="login__story-top">
            <BrandMark size={38} />
            <span>Telegram Join</span>
          </div>

          <div className="login__story-copy">
            <p className="login__kicker">Admin dashboard</p>
            <p className="login__story-title">
              Every tap,
              <br />
              <em>counted.</em>
            </p>
            <p className="login__story-text">
              Watch clicks and Telegram joins come in, and update your invite link without
              touching code.
            </p>
          </div>

          <ul className="login__features">
            <li>
              <span className="login__feature-icon">
                <CursorClickIcon size={16} />
              </span>
              Live click tracking
            </li>
            <li>
              <span className="login__feature-icon">
                <UsersIcon size={16} />
              </span>
              Telegram join sync
            </li>
            <li>
              <span className="login__feature-icon">
                <ShieldIcon size={16} />
              </span>
              Password protected
            </li>
          </ul>

          <ActivityIcon className="login__story-mark" size={210} />
        </aside>

        <section className="login__panel" aria-labelledby="login-title">
          <div className="login__mobile-brand">
            <BrandMark size={32} />
            <span>Telegram Join</span>
          </div>

          <p className="login__eyebrow">Admin access</p>
          <h1 id="login-title" className="login__title">
            Welcome back.
          </h1>
          <p className="login__lead">Enter the admin password to open your dashboard.</p>

          {notice ? (
            <p className="login__notice" role="status">
              {notice}
            </p>
          ) : null}

          <form className="login__form" onSubmit={handleSubmit} noValidate>
            <input type="text" name="username" value="admin" autoComplete="username" readOnly hidden />
            <label htmlFor="admin-password">Password</label>
            <div className={error ? "password-field password-field--error" : "password-field"}>
              <LockIcon size={18} className="password-field__icon" />
              <input
                ref={inputRef}
                id="admin-password"
                name="password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="Enter admin password"
                autoComplete="current-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                disabled={submitting}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? "login-error" : undefined}
              />
              <button
                type="button"
                className="password-field__toggle"
                onClick={() => setShowPassword((visible) => !visible)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
              >
                {showPassword ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
              </button>
            </div>

            {error ? (
              <p className="login__error" id="login-error" role="alert">
                {error}
              </p>
            ) : null}

            <button className="btn-primary login__submit" type="submit" disabled={submitting} aria-busy={submitting}>
              {submitting ? (
                <>
                  <span className="spinner spinner--small" aria-hidden="true" />
                  Checking…
                </>
              ) : (
                <>
                  Open dashboard
                  <ArrowRightIcon size={18} />
                </>
              )}
            </button>
          </form>

          <div className="login__foot">
            <a href="/">← Back to landing page</a>
            <span>Private admin area</span>
          </div>
        </section>
      </main>
    </div>
  );
}
