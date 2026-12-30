package httpapi

import (
	"net/http"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/version"
)

// The admin page, the security log and sharing subnotebooks with guests.

func (h *handlers) GetAdminStatus(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	ctx := r.Context()
	if err := h.acc.InstanceAccess(ctx, a.User.ID, authz.ViewInstance); err != nil {
		h.fail(w, r, err)
		return
	}
	users, err := h.acc.CountUsers(ctx, a.User.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := api.AdminStatus{
		Version: version.Version, Commit: version.Commit, Dialect: api.AdminStatusDialect(h.dialect),
		EmailMode: api.AdminStatusEmailMode(h.mailMode), Passkeys: h.acc.PasskeysAvailable(),
		BaseUrl: h.baseURL, Users: users,
	}
	if h.updates != nil {
		if r := h.updates(); r != nil {
			out.Update = &api.UpdateNotice{Version: r.Version, Url: r.URL, PublishedAt: r.PublishedAt}
		}
	}
	if h.schema != nil {
		if out.Schema, out.LatestSchema, err = h.schema.SchemaVersion(ctx); err != nil {
			h.fail(w, r, err)
			return
		}
		at, err := h.schema.LastMigrated(ctx)
		if err != nil {
			h.fail(w, r, err)
			return
		}
		if !at.IsZero() {
			out.MigratedAt = &at
		}
	}
	if h.backup != nil {
		st, err := h.backup.Status(ctx)
		if err != nil {
			h.fail(w, r, err)
			return
		}
		nightly, hour := h.backup.Nightly()
		b := api.BackupStatus{
			Nightly: nightly, Hour: hour, Dir: h.backup.Dir(), LastOkAt: st.LastOKAt, LastErrorAt: st.LastErrorAt,
			Recent: make([]api.Backup, len(st.Recent)),
		}
		if st.LastError != "" {
			b.LastError = &st.LastError
		}
		for i, info := range st.Recent {
			b.Recent[i] = api.Backup{Name: info.Name, At: info.At, Kind: api.BackupKind(info.Kind), Schema: info.Schema, Size: info.Size}
		}
		out.Backup = &b
	}
	if h.scheduled != nil {
		st, err := h.scheduled.Status(ctx)
		if err != nil {
			h.fail(w, r, err)
			return
		}
		out.Export = &api.ExportStatus{Dir: st.Dir, Hour: st.Hour, Keep: st.Keep, LastOkAt: st.LastOKAt, LastErrorAt: st.LastErrorAt,
			Missing: st.Missing, Kept: st.Kept}
		if st.LastError != "" {
			out.Export.LastError = &st.LastError
		}
	}
	if h.mailbox != nil {
		st := h.mailbox.Status()
		out.Mailbox = &api.MailboxStatus{Address: h.mailboxAddress, Host: st.Host}
		if !st.LastCheck.IsZero() {
			out.Mailbox.LastCheckAt = &st.LastCheck
		}
		if st.LastError != "" {
			out.Mailbox.LastError = &st.LastError
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) RequestBackup(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := h.acc.InstanceAccess(r.Context(), a.User.ID, authz.BackUpInstance); err != nil {
		h.fail(w, r, err)
		return
	}
	if h.backup == nil {
		h.fail(w, r, apperr.New(apperr.Unavailable, "Backups are not available on this server."))
		return
	}
	if err := h.backup.Request(r.Context()); err != nil {
		h.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

func (h *handlers) RequestExport(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := h.acc.InstanceAccess(r.Context(), a.User.ID, authz.BackUpInstance); err != nil {
		h.fail(w, r, err)
		return
	}
	if h.scheduled == nil {
		h.fail(w, r, apperr.New(apperr.Unavailable, "No folder for exports is set on this server (PRESTON_EXPORT_DIR)."))
		return
	}
	if err := h.scheduled.Request(r.Context()); err != nil {
		h.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

func adminUserJSON(u accounts.AdminUser) api.AdminUser {
	former := u.FormerEmails
	if former == nil {
		former = []string{}
	}
	return api.AdminUser{
		FormerEmails: former,
		Id:           u.ID, Email: u.Email, Name: u.Name, Avatar: avatarPath(u.Avatar), IsInstanceAdmin: u.IsInstanceAdmin,
		CreatedAt: u.CreatedAt, Devices: u.Devices, LastActiveAt: u.LastActiveAt,
	}
}

func (h *handlers) ListAdminUsers(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	users, err := h.acc.Users(r.Context(), a.User.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.AdminUser, len(users))
	for i, u := range users {
		out[i] = adminUserJSON(u)
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) UpdateAdminUser(w http.ResponseWriter, r *http.Request, userID api.UserId) {
	a := h.requireUser(w, r)
	var body api.UpdateAdminUserJSONBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	// Making an admin hands over the instance, and taking it away lets a
	// stolen session leave itself the only admin, so a stolen session
	// alone must not be enough for either.
	if !h.requireRecentSignIn(w, r, a) {
		return
	}
	u, err := h.acc.SetInstanceAdmin(r.Context(), a.User.ID, userID, body.IsInstanceAdmin, clientOf(r))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, adminUserJSON(u))
}

// SignOutUser takes the person's passkeys and second step with their
// sessions, leaving an email link enough to sign them in, so it needs a
// recent sign-in as resetting their second step does. Signing yourself out
// this way is held to the same rule: it removes your own passkeys and
// second step, which Settings, Security asks a recent sign-in for too.
func (h *handlers) SignOutUser(w http.ResponseWriter, r *http.Request, userID api.UserId) {
	a := h.requireUser(w, r)
	if a == nil || !h.requireRecentSignIn(w, r, a) {
		return
	}
	var body api.SignOutUserJSONRequestBody
	if r.ContentLength != 0 && !h.decode(w, r, &body) {
		return
	}
	email := ""
	if body.Email != nil {
		email = *body.Email
	}
	n, err := h.acc.SignOutEverywhere(r.Context(), a.User.ID, userID, email, clientOf(r))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	if userID == a.User.ID {
		h.clearSessionCookie(w)
	}
	writeJSON(w, http.StatusOK, struct {
		Sessions int `json:"sessions"`
	}{n})
}

func (h *handlers) ListAdminInvites(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	invites, err := h.acc.AllInvites(r.Context(), a.User.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.AdminInvite, len(invites))
	for i, inv := range invites {
		out[i] = api.AdminInvite{
			Id: inv.ID, NotebookId: inv.NotebookID, NotebookName: inv.NotebookName, Email: inv.Email,
			Role: api.Role(inv.Role), InvitedByName: inv.InvitedByName, CreatedAt: inv.CreatedAt, ExpiresAt: inv.ExpiresAt,
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) CancelAdminInvite(w http.ResponseWriter, r *http.Request, inviteID api.InviteId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := h.acc.CancelInvite(r.Context(), a.User.ID, inviteID); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}

func (h *handlers) ListSecurityEvents(w http.ResponseWriter, r *http.Request, params api.ListSecurityEventsParams) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	before, limit := "", 0
	if params.Before != nil {
		before = *params.Before
	}
	if params.Limit != nil {
		limit = *params.Limit
	}
	events, more, err := h.acc.SecurityEvents(r.Context(), a.User.ID, before, limit)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := api.SecurityEventPage{Events: make([]api.SecurityEvent, len(events)), More: more}
	for i, ev := range events {
		out.Events[i] = api.SecurityEvent{
			Id: ev.ID, Kind: api.SecurityEventKind(ev.Kind), Method: ev.Method, NewDevice: ev.NewDevice,
			Detail: ev.Detail, Ip: ev.Ip, UserAgent: ev.UserAgent, CreatedAt: ev.CreatedAt,
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) ListSubnotebookGuests(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	guests, err := h.acc.SubnotebookGuests(r.Context(), a.User.ID, notebookID, subnotebookID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.SubnotebookGuest, len(guests))
	for i, g := range guests {
		out[i] = api.SubnotebookGuest{UserId: g.ID, Name: g.Name, Email: g.Email, Avatar: avatarPath(g.Avatar), Shared: g.SharedAt.Valid}
		if g.SharedAt.Valid {
			out[i].SharedAt = &g.SharedAt.Time
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) ShareSubnotebook(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId, userID api.UserId) {
	h.share(w, r, notebookID, subnotebookID, userID, true)
}

func (h *handlers) UnshareSubnotebook(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId, userID api.UserId) {
	h.share(w, r, notebookID, subnotebookID, userID, false)
}

func (h *handlers) share(w http.ResponseWriter, r *http.Request, notebookID, subnotebookID, userID string, on bool) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := h.acc.ShareSubnotebook(r.Context(), a.User.ID, notebookID, subnotebookID, userID, on); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}
