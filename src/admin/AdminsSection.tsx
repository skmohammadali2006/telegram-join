import { useState, type FormEvent } from "react";
import {
  ApiError,
  createAdmin,
  deleteAdmin,
  resetAdminPassword,
  updateAdmin,
  type WorkspaceSummary,
} from "../lib/adminApi";
import { formatDay, formatMoney, formatNumber, formatRelativeTime } from "../lib/format";
import { PageHead, RefreshButton, workspaceStatusLabel, type RangeDays } from "./ui";

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,23}$/;
const FEE_RE = /^\d{1,7}(\.\d{1,2})?$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

type Notify = (message: string, tone?: "success" | "error") => void;
type EditorMode = "edit" | "password" | "payment" | "delete";

function feeToCents(value: string): number | null {
  const clean = value.trim();
  if (!clean) return 0;
  if (!FEE_RE.test(clean)) return null;
  const cents = Math.round(Number(clean) * 100);
  return Number.isSafeInteger(cents) && cents >= 0 && cents <= 100_000_000 ? cents : null;
}

function centsToInput(cents: number): string {
  if (!Number.isFinite(cents) || cents <= 0) return "";
  return (cents / 100).toFixed(2).replace(/\.00$/, "");
}

function datePlusDays(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

type Props = {
  token: string;
  workspaces: WorkspaceSummary[];
  days: RangeDays;
  refreshing: boolean;
  onRefresh: () => void;
  onChanged: (message: string) => void;
  onUnauthorized: () => void;
  onNotify: Notify;
  onInspect: (workspaceId: string) => void;
};

function pageError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function CreateAdminForm({
  token,
  onCreated,
  onCancel,
  onUnauthorized,
}: {
  token: string;
  onCreated: (message: string) => void;
  onCancel: () => void;
  onUnauthorized: () => void;
}) {
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [telegramUrl, setTelegramUrl] = useState("");
  const [chatId, setChatId] = useState("");
  const [monthlyFee, setMonthlyFee] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [paidUntil, setPaidUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const cleanUsername = username.trim().toLowerCase();
    const cleanName = displayName.trim();
    if (!USERNAME_RE.test(cleanUsername)) {
      setError("Use 3 to 24 lowercase letters, numbers, hyphens or underscores, starting with a letter or number.");
      return;
    }
    if (!cleanName || cleanName.length > 60) {
      setError("Enter a display name up to 60 characters.");
      return;
    }
    if (password.length < 10 || password.length > 128) {
      setError("Use a password between 10 and 128 characters.");
      return;
    }
    if (!telegramUrl.trim()) {
      setError("Enter the Telegram link this admin's landing page should open.");
      return;
    }
    const feeCents = feeToCents(monthlyFee);
    if (feeCents === null) {
      setError("Enter a monthly fee between 0 and 1,000,000 with up to two decimal places.");
      return;
    }
    const cleanCurrency = currency.trim().toUpperCase() || "USD";
    if (!CURRENCY_RE.test(cleanCurrency)) {
      setError("Use a three-letter currency code such as USD.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await createAdmin(token, {
        username: cleanUsername,
        display_name: cleanName,
        password,
        telegram_url: telegramUrl.trim(),
        telegram_chat_id: chatId.trim(),
        monthly_fee_cents: feeCents,
        currency: cleanCurrency,
        paid_until: paidUntil || null,
      });
      onCreated(`Admin @${cleanUsername} created.`);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        onUnauthorized();
        return;
      }
      setError(pageError(caught, "Couldn't create the admin account. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="admin-form" onSubmit={handleSubmit} noValidate aria-labelledby="new-admin-title">
      <div className="section-head">
        <div>
          <h2 id="new-admin-title">New admin account</h2>
          <p>Each admin gets a separate workspace, landing link and click history.</p>
        </div>
      </div>

      <div className="form-grid">
        <div className="field">
          <label htmlFor="new-admin-display-name">Display name</label>
          <input
            id="new-admin-display-name"
            name="display_name"
            type="text"
            value={displayName}
            onChange={(event) => {
              setDisplayName(event.target.value);
              if (error) setError(null);
            }}
            placeholder="For example, Priya or Growth team"
            maxLength={60}
            autoComplete="off"
            disabled={busy}
          />
        </div>

        <div className="field">
          <label htmlFor="new-admin-username">Username</label>
          <input
            id="new-admin-username"
            name="username"
            type="text"
            value={username}
            onChange={(event) => {
              setUsername(event.target.value.toLowerCase());
              if (error) setError(null);
            }}
            placeholder="priya"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="off"
            disabled={busy}
            aria-describedby="new-admin-username-help"
          />
          <span className="field-help" id="new-admin-username-help">
            3 to 24 lowercase letters, numbers, hyphens or underscores.
          </span>
        </div>

        <div className="field">
          <label htmlFor="new-admin-password">Password</label>
          <input
            id="new-admin-password"
            name="password"
            type="password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              if (error) setError(null);
            }}
            placeholder="At least 10 characters"
            autoComplete="new-password"
            disabled={busy}
            aria-describedby="new-admin-password-help"
          />
          <span className="field-help" id="new-admin-password-help">
            Share it with the admin through a private channel.
          </span>
        </div>

        <div className="field">
          <label htmlFor="new-admin-url">Telegram link</label>
          <input
            id="new-admin-url"
            name="telegram_url"
            type="url"
            inputMode="url"
            value={telegramUrl}
            onChange={(event) => {
              setTelegramUrl(event.target.value);
              if (error) setError(null);
            }}
            placeholder="https://t.me/their_channel"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            disabled={busy}
          />
        </div>

        <div className="field">
          <label htmlFor="new-admin-chat-id">Telegram chat ID (optional)</label>
          <input
            id="new-admin-chat-id"
            name="telegram_chat_id"
            type="text"
            value={chatId}
            onChange={(event) => {
              setChatId(event.target.value);
              if (error) setError(null);
            }}
            placeholder="-1001234567890 or @channel"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            disabled={busy}
            aria-describedby="new-admin-chat-id-help"
          />
          <span className="field-help" id="new-admin-chat-id-help">
            Needed for private invite links. Public t.me links work without it.
          </span>
        </div>
        <div className="field">
          <label htmlFor="new-admin-monthly-fee">Monthly fee (optional)</label>
          <input
            id="new-admin-monthly-fee"
            name="monthly_fee"
            type="text"
            inputMode="decimal"
            value={monthlyFee}
            onChange={(event) => {
              setMonthlyFee(event.target.value);
              if (error) setError(null);
            }}
            placeholder="0"
            autoComplete="off"
            disabled={busy}
            aria-describedby="new-admin-monthly-fee-help"
          />
          <span className="field-help" id="new-admin-monthly-fee-help">
            Recorded for the super admin ledger. It does not charge anyone.
          </span>
        </div>

        <div className="field">
          <label htmlFor="new-admin-currency">Currency</label>
          <input
            id="new-admin-currency"
            name="currency"
            type="text"
            value={currency}
            onChange={(event) => {
              setCurrency(event.target.value.toUpperCase());
              if (error) setError(null);
            }}
            placeholder="USD"
            maxLength={3}
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            disabled={busy}
            aria-describedby="new-admin-currency-help"
          />
          <span className="field-help" id="new-admin-currency-help">
            Three-letter code, for example USD or INR.
          </span>
        </div>

        <div className="field field--wide">
          <label htmlFor="new-admin-paid-until">Paid until (optional)</label>
          <div className="date-field">
            <input
              id="new-admin-paid-until"
              name="paid_until"
              type="date"
              value={paidUntil}
              onChange={(event) => {
                setPaidUntil(event.target.value);
                if (error) setError(null);
              }}
              disabled={busy}
              aria-describedby="new-admin-paid-until-help"
            />
            <button
              className="text-link text-link--button"
              type="button"
              onClick={() => setPaidUntil(datePlusDays(30))}
              disabled={busy}
            >
              Set 30 days from today
            </button>
          </div>
          <span className="field-help" id="new-admin-paid-until-help">
            Public link stays active through this date (UTC), then pauses automatically. Leave empty for
            no automatic pause.
          </span>
        </div>
      </div>

      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="form-actions">
        <button className="btn-primary btn-primary--compact" type="submit" disabled={busy}>
          {busy ? (
            <>
              <span className="spinner spinner--small" aria-hidden="true" />
              Creating
            </>
          ) : (
            "Create admin"
          )}
        </button>
        <button className="btn-secondary" type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function AdminEditor({
  workspace,
  mode,
  token,
  onSaved,
  onCancel,
  onUnauthorized,
}: {
  workspace: WorkspaceSummary;
  mode: EditorMode;
  token: string;
  onSaved: (message: string) => void;
  onCancel: () => void;
  onUnauthorized: () => void;
}) {
  const [displayName, setDisplayName] = useState(workspace.display_name);
  const [chatId, setChatId] = useState(workspace.telegram_chat_id ?? "");
  const [telegramUrl, setTelegramUrl] = useState(
    workspace.is_placeholder ? "" : workspace.telegram_url,
  );
  const [monthlyFee, setMonthlyFee] = useState(centsToInput(workspace.monthly_fee_cents));
  const [currency, setCurrency] = useState(workspace.currency || "USD");
  const [paidUntil, setPaidUntil] = useState(workspace.paid_until ?? "");
  const [password, setPassword] = useState("");
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;

    setBusy(true);
    setError(null);
    try {
      if (mode === "edit") {
        const cleanName = displayName.trim();
        if (!cleanName || cleanName.length > 60) {
          setError("Enter a display name up to 60 characters.");
          setBusy(false);
          return;
        }
        if (!telegramUrl.trim()) {
          setError("Enter a valid Telegram link for this admin.");
          setBusy(false);
          return;
        }
        await updateAdmin(token, {
          admin_id: workspace.id,
          display_name: cleanName,
          telegram_chat_id: chatId.trim() || null,
          telegram_url: telegramUrl.trim(),
        });
        onSaved(`Admin @${workspace.username} updated.`);
      } else if (mode === "password") {
        if (password.length < 10 || password.length > 128) {
          setError("Use a password between 10 and 128 characters.");
          setBusy(false);
          return;
        }
        await resetAdminPassword(token, workspace.id, password);
        onSaved(`Password reset for @${workspace.username}. Existing sessions were signed out.`);
      } else if (mode === "payment") {
        const feeCents = feeToCents(monthlyFee);
        if (feeCents === null) {
          setError("Enter a monthly fee between 0 and 1,000,000 with up to two decimal places.");
          setBusy(false);
          return;
        }
        const cleanCurrency = currency.trim().toUpperCase() || "USD";
        if (!CURRENCY_RE.test(cleanCurrency)) {
          setError("Use a three-letter currency code such as USD.");
          setBusy(false);
          return;
        }
        await updateAdmin(token, {
          admin_id: workspace.id,
          monthly_fee_cents: feeCents,
          currency: cleanCurrency,
          paid_until: paidUntil || null,
        });
        onSaved(`Payment details saved for @${workspace.username}.`);
      } else {
        await deleteAdmin(token, workspace.id, confirmName.trim());
        onSaved(`Admin @${workspace.username} deleted.`);
      }
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        onUnauthorized();
        return;
      }
      setError(pageError(caught, "Couldn't save this change. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="inline-editor" onSubmit={handleSubmit} noValidate>
      {mode === "edit" ? (
        <>
          <p className="inline-editor__title">Edit @{workspace.username}</p>
          <div className="form-grid">
            <div className="field">
              <label htmlFor={`edit-name-${workspace.id}`}>Display name</label>
              <input
                id={`edit-name-${workspace.id}`}
                name="display_name"
                type="text"
                value={displayName}
                onChange={(event) => {
                  setDisplayName(event.target.value);
                  if (error) setError(null);
                }}
                maxLength={60}
                disabled={busy}
              />
            </div>
            <div className="field">
              <label htmlFor={`edit-chat-${workspace.id}`}>Telegram chat ID</label>
              <input
                id={`edit-chat-${workspace.id}`}
                name="telegram_chat_id"
                type="text"
                value={chatId}
                onChange={(event) => {
                  setChatId(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="-1001234567890 or @channel"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={busy}
              />
            </div>
            <div className="field field--wide">
              <label htmlFor={`edit-url-${workspace.id}`}>Telegram link</label>
              <input
                id={`edit-url-${workspace.id}`}
                name="telegram_url"
                type="url"
                inputMode="url"
                value={telegramUrl}
                onChange={(event) => {
                  setTelegramUrl(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="https://t.me/their_channel"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={busy}
              />
            </div>
          </div>
        </>
      ) : mode === "password" ? (
        <>
          <p className="inline-editor__title">Reset password for @{workspace.username}</p>
          <div className="field">
            <label htmlFor={`reset-password-${workspace.id}`}>New password</label>
            <input
              id={`reset-password-${workspace.id}`}
              name="new_password"
              type="password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                if (error) setError(null);
              }}
              placeholder="At least 10 characters"
              autoComplete="new-password"
              disabled={busy}
              aria-describedby={`reset-password-help-${workspace.id}`}
            />
            <span className="field-help" id={`reset-password-help-${workspace.id}`}>
              Existing sessions for this admin are signed out right away.
            </span>
          </div>
        </>
      ) : mode === "payment" ? (
        <>
          <p className="inline-editor__title">Payment for @{workspace.username}</p>
          <div className="form-grid">
            <div className="field">
              <label htmlFor={`edit-fee-${workspace.id}`}>Monthly fee</label>
              <input
                id={`edit-fee-${workspace.id}`}
                name="monthly_fee"
                type="text"
                inputMode="decimal"
                value={monthlyFee}
                onChange={(event) => {
                  setMonthlyFee(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="0"
                autoComplete="off"
                disabled={busy}
              />
            </div>
            <div className="field">
              <label htmlFor={`edit-currency-${workspace.id}`}>Currency</label>
              <input
                id={`edit-currency-${workspace.id}`}
                name="currency"
                type="text"
                value={currency}
                onChange={(event) => {
                  setCurrency(event.target.value.toUpperCase());
                  if (error) setError(null);
                }}
                placeholder="USD"
                maxLength={3}
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                disabled={busy}
              />
            </div>
            <div className="field field--wide">
              <label htmlFor={`edit-paid-until-${workspace.id}`}>Paid until</label>
              <div className="date-field">
                <input
                  id={`edit-paid-until-${workspace.id}`}
                  name="paid_until"
                  type="date"
                  value={paidUntil}
                  onChange={(event) => {
                    setPaidUntil(event.target.value);
                    if (error) setError(null);
                  }}
                  disabled={busy}
                  aria-describedby={`edit-paid-until-help-${workspace.id}`}
                />
                <button
                  className="text-link text-link--button"
                  type="button"
                  onClick={() => setPaidUntil(datePlusDays(30))}
                  disabled={busy}
                >
                  Set 30 days from today
                </button>
              </div>
              <span className="field-help" id={`edit-paid-until-help-${workspace.id}`}>
                Public link stays active through this date (UTC), then pauses automatically. Leave empty
                for no automatic pause.
              </span>
            </div>
          </div>
        </>
      ) : (
        <>
          <p className="inline-editor__title">Delete @{workspace.username}</p>
          <p className="inline-editor__text">
            This removes the admin account, its landing link and its click history. Type{" "}
            <strong>{workspace.username}</strong> to confirm.
          </p>
          <div className="field">
            <label htmlFor={`confirm-delete-${workspace.id}`}>Confirm username</label>
            <input
              id={`confirm-delete-${workspace.id}`}
              name="confirm_username"
              type="text"
              value={confirmName}
              onChange={(event) => {
                setConfirmName(event.target.value);
                if (error) setError(null);
              }}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={busy}
            />
          </div>
        </>
      )}

      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="form-actions">
        <button
          className={mode === "delete" ? "btn-danger" : "btn-primary btn-primary--compact"}
          type="submit"
          disabled={busy || (mode === "delete" && confirmName.trim() !== workspace.username)}
        >
          {busy
            ? "Saving"
            : mode === "delete"
              ? "Delete admin"
              : mode === "password"
                ? "Reset password"
                : mode === "payment"
                  ? "Save payment"
                  : "Save changes"}
        </button>
        <button className="btn-secondary" type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function AdminsSection({
  token,
  workspaces,
  days,
  refreshing,
  onRefresh,
  onChanged,
  onUnauthorized,
  onNotify,
  onInspect,
}: Props) {
  const [showCreate, setShowCreate] = useState(false);
  const [editor, setEditor] = useState<{ id: string; mode: EditorMode } | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const admins = workspaces.filter((workspace) => workspace.kind === "admin");
  const dueCount = admins.filter((workspace) => workspace.is_payment_due).length;

  const handleToggle = async (workspace: WorkspaceSummary) => {
    if (togglingId) return;
    setTogglingId(workspace.id);
    try {
      await updateAdmin(token, { admin_id: workspace.id, is_active: !workspace.is_active });
      onChanged(
        workspace.is_active
          ? `Admin @${workspace.username} paused. Their session was signed out.`
          : workspace.is_payment_due
            ? `Admin @${workspace.username} resumed manually. Their public link stays paused until the payment date is renewed.`
            : `Admin @${workspace.username} resumed.`,
      );
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        onUnauthorized();
        return;
      }
      onNotify(pageError(caught, "Couldn't update this admin. Please try again."), "error");
    } finally {
      setTogglingId(null);
    }
  };

  const handleSaved = (message: string) => {
    setEditor(null);
    onChanged(message);
  };

  return (
    <>
      <PageHead
        title="Admins"
        description="Create admin accounts, set their landing destinations and control their access."
        actions={
          <>
            <RefreshButton refreshing={refreshing} onRefresh={onRefresh} />
            <button
              className="btn-primary btn-primary--compact"
              type="button"
              aria-expanded={showCreate}
              aria-controls="new-admin-panel"
              onClick={() => setShowCreate((open) => !open)}
            >
              {showCreate ? "Close form" : "New admin"}
            </button>
          </>
        }
      />

      {showCreate ? (
        <section className="section-block" id="new-admin-panel">
          <CreateAdminForm
            token={token}
            onCreated={(message) => {
              setShowCreate(false);
              onChanged(message);
            }}
            onCancel={() => setShowCreate(false)}
            onUnauthorized={onUnauthorized}
          />
        </section>
      ) : null}

      <section className="section-block" aria-labelledby="admin-list-title">
        <div className="section-head">
          <div>
            <h2 id="admin-list-title">Admin accounts</h2>
            <p>
              {admins.length} {admins.length === 1 ? "admin account" : "admin accounts"}.
              {dueCount > 0 ? ` ${dueCount} past the payment date.` : ""} Paused accounts cannot sign in;
              paused or payment-due accounts stop counting public clicks.
            </p>
          </div>
        </div>

        {admins.length === 0 ? (
          <div className="empty-state">
            <p>No admin accounts yet</p>
            <span>Create an admin to give someone their own landing page and dashboard.</span>
            {!showCreate ? (
              <button className="btn-primary btn-primary--compact" type="button" onClick={() => setShowCreate(true)}>
                Create the first admin
              </button>
            ) : null}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table admins-table">
              <caption className="sr-only">Admin accounts</caption>
              <thead>
                <tr>
                  <th scope="col">Admin</th>
                  <th scope="col">Status</th>
                  <th scope="col">Payment</th>
                  <th scope="col">Telegram link</th>
                  <th scope="col" className="num">Total clicks</th>
                  <th scope="col" className="num">Last {days} days</th>
                  <th scope="col">Last login</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {admins.map((workspace) => {
                  const isEditing = editor?.id === workspace.id;
                  return (
                    <AdminRows
                      key={workspace.id}
                      workspace={workspace}
                      isEditing={isEditing}
                      editor={isEditing ? editor : null}
                      toggling={togglingId === workspace.id}
                      token={token}
                      onInspect={() => onInspect(workspace.id)}
                      onEdit={(mode) => setEditor({ id: workspace.id, mode })}
                      onCloseEditor={() => setEditor(null)}
                      onSaved={handleSaved}
                      onToggle={() => void handleToggle(workspace)}
                      onUnauthorized={onUnauthorized}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function AdminRows({
  workspace,
  isEditing,
  editor,
  toggling,
  token,
  onInspect,
  onEdit,
  onCloseEditor,
  onSaved,
  onToggle,
  onUnauthorized,
}: {
  workspace: WorkspaceSummary;
  isEditing: boolean;
  editor: { id: string; mode: EditorMode } | null;
  toggling: boolean;
  token: string;
  onInspect: () => void;
  onEdit: (mode: EditorMode) => void;
  onCloseEditor: () => void;
  onSaved: (message: string) => void;
  onToggle: () => void;
  onUnauthorized: () => void;
}) {
  const status = workspaceStatusLabel(workspace);
  return (
    <>
      <tr>
        <td>
          <span className="cell-title">{workspace.display_name}</span>
          <span className="cell-sub">@{workspace.username}</span>
        </td>
        <td>{status === "Active" ? "Active" : <span className="state-paused">{status}</span>}</td>
        <td>
          <span className="cell-title">
            {workspace.paid_until ? `Paid until ${formatDay(workspace.paid_until)}` : "No payment date"}
          </span>
          <span className="cell-sub">
            {workspace.monthly_fee_cents > 0
              ? `${formatMoney(workspace.monthly_fee_cents, workspace.currency)} per month`
              : "No fee recorded"}
          </span>
        </td>
        <td>
          <span className="mono-cell" title={workspace.telegram_url}>
            {workspace.is_placeholder
              ? "Placeholder"
              : workspace.telegram_url.replace(/^https?:\/\//, "")}
          </span>
        </td>
        <td className="num">{formatNumber(workspace.stats.total_clicks)}</td>
        <td className="num">{formatNumber(workspace.range_clicks)}</td>
        <td>
          {workspace.last_login_at ? (
            <span title={workspace.last_login_at}>{formatRelativeTime(workspace.last_login_at)}</span>
          ) : (
            "Never"
          )}
        </td>
        <td>
          <div className="row-actions">
            <button className="btn-secondary btn-secondary--compact" type="button" onClick={onInspect}>
              Analytics
            </button>
            <button
              className="btn-secondary btn-secondary--compact"
              type="button"
              onClick={() => onEdit("edit")}
              aria-expanded={isEditing && editor?.mode === "edit"}
            >
              Edit
            </button>
            <button
              className="btn-secondary btn-secondary--compact"
              type="button"
              onClick={() => onEdit("payment")}
              aria-expanded={isEditing && editor?.mode === "payment"}
            >
              Payment
            </button>
            <button
              className="btn-secondary btn-secondary--compact"
              type="button"
              onClick={() => onEdit("password")}
              aria-expanded={isEditing && editor?.mode === "password"}
            >
              Password
            </button>
            <button
              className="btn-secondary btn-secondary--compact"
              type="button"
              onClick={onToggle}
              disabled={toggling}
            >
              {toggling ? "Saving" : workspace.is_active ? "Pause" : "Resume"}
            </button>
            <button
              className="btn-danger btn-danger--compact"
              type="button"
              onClick={() => onEdit("delete")}
              aria-expanded={isEditing && editor?.mode === "delete"}
            >
              Delete
            </button>
          </div>
        </td>
      </tr>
      {isEditing && editor ? (
        <tr className="editor-row">
          <td colSpan={8}>
            <AdminEditor
              key={`${workspace.id}-${editor.mode}`}
              workspace={workspace}
              mode={editor.mode}
              token={token}
              onSaved={onSaved}
              onCancel={onCloseEditor}
              onUnauthorized={onUnauthorized}
            />
          </td>
        </tr>
      ) : null}
    </>
  );
}
