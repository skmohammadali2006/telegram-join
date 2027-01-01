import { useRef, useState, type FormEvent } from "react";
import { BrandMark } from "../components/Brand";
import { ArrowRightIcon, EyeIcon, EyeOffIcon } from "../components/Icons";
import { ApiError, loginAdmin } from "../lib/adminApi";
import { landingHref } from "../lib/paths";

type Props = {
  onLogin: (token: string, expiresAt: number) => void;
  notice?: string | null;
};

export function AdminLogin({ onLogin, notice }: Props) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const cleanUsername = username.trim().toLowerCase();
    if (!cleanUsername) {
      setError("Enter your username.");
      usernameRef.current?.focus();
      return;
    }
    if (!password) {
      setError("Enter your password.");
      passwordRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const result = await loginAdmin(cleanUsername, password);
      setSubmitting(false);
      onLogin(result.token, result.expires_at);
    } catch (caught) {
      setSubmitting(false);
      if (caught instanceof ApiError) {
        setError(caught.message);
        if (caught.code === "invalid_password") {
          setPassword("");
          passwordRef.current?.focus();
        }
      } else {
        setError("Couldn't sign in right now. Please try again.");
      }
    }
  };

  return (
    <div className="login">
      <main className="login__shell">
        <aside className="login__story">
          <div className="login__brand">
            <BrandMark size={32} />
            <span>Telegram Join</span>
          </div>

          <div className="login__story-copy">
            <p className="login__statement">Every tap, counted.</p>
            <p className="login__story-text">
              Watch clicks and Telegram joins arrive live, and change your invite link without
              touching code.
            </p>
          </div>

          <ul className="login__features">
            <li>Live click tracking</li>
            <li>Telegram join sync</li>
            <li>Private admin workspace</li>
          </ul>
        </aside>

        <section className="login__panel" aria-labelledby="login-title">
          <div className="login__mobile-brand">
            <BrandMark size={28} />
            <span>Telegram Join</span>
          </div>

          <h1 id="login-title" className="login__title">
            Sign in
          </h1>
          <p className="login__lead">Use your admin username and password to open the dashboard.</p>

          {notice ? (
            <p className="login__notice" role="status">
              {notice}
            </p>
          ) : null}

          <form className="login__form" onSubmit={handleSubmit} noValidate>
            <div className="login__field">
              <label htmlFor="admin-username">Username</label>
              <input
                ref={usernameRef}
                id="admin-username"
                name="username"
                type="text"
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="Your username"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                disabled={submitting}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? "login-error" : undefined}
              />
            </div>

            <div className="login__field">
              <label htmlFor="admin-password">Password</label>
              <div className={error ? "password-field password-field--error" : "password-field"}>
                <input
                  ref={passwordRef}
                  id="admin-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="Your password"
                  autoComplete="current-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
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
            </div>

            {error ? (
              <p className="login__error" id="login-error" role="alert">
                {error}
              </p>
            ) : null}

            <button
              className="btn-primary login__submit"
              type="submit"
              disabled={submitting}
              aria-busy={submitting}
            >
              {submitting ? (
                <>
                  <span className="spinner spinner--small" aria-hidden="true" />
                  Checking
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
            <a href={landingHref}>Back to landing page</a>
            <span>Private admin area</span>
          </div>
        </section>
      </main>
    </div>
  );
}
