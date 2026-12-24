package store

import (
	"context"
	"crypto/rand"
	"errors"
	"io/fs"
	"strconv"
	"strings"
	"testing"

	"github.com/liaozzzzzz/necto/core/identity"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	st, err := Open(context.Background(), t.TempDir()+"/hub.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

// latestMigrationVersion reads the highest embedded migration so the check
// does not need editing each time a migration is added.
func latestMigrationVersion() int {
	entries, _ := fs.ReadDir(migrations, "migrations")
	latest := 0
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".sql") || len(name) < 6 || name[0] != 'v' {
			continue
		}
		if v, err := strconv.Atoi(name[1:5]); err == nil && v > latest {
			latest = v
		}
	}
	return latest
}

func TestOpenMigrationAndNewerSchemaRefusal(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	version, err := st.SchemaVersion(ctx)
	if err != nil || version != latestMigrationVersion() {
		t.Fatalf("schema version = %d, %v", version, err)
	}
	if _, err := st.db.ExecContext(ctx, "PRAGMA user_version = 99"); err != nil {
		t.Fatal(err)
	}
	path := st.Path()
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(ctx, path); err == nil {
		t.Fatal("opening a newer schema succeeded")
	}
}

func TestAdminSessionPersistence(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	if err := st.CreateAdmin(ctx, "admin", "hash-placeholder", 1000); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateAdmin(ctx, "admin", "hash-placeholder", 1000); !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("duplicate admin error = %v", err)
	}
	hash := []byte("01234567890123456789012345678901")
	if err := st.CreateAdminSession(ctx, hash, "admin", 1000, 2000); err != nil {
		t.Fatal(err)
	}
	session, err := st.GetAdminSession(ctx, hash)
	if err != nil {
		t.Fatal(err)
	}
	if session.Username != "admin" || session.ExpiresAtMs != 2000 || session.Disabled {
		t.Fatalf("unexpected session: %+v", session)
	}
	if err := st.TouchAdminSession(ctx, hash, 1500, 2500); err != nil {
		t.Fatal(err)
	}
	session, _ = st.GetAdminSession(ctx, hash)
	if session.LastSeenMs != 1500 || session.ExpiresAtMs != 2500 {
		t.Fatalf("session was not touched: %+v", session)
	}
}

func TestSchemaHasNoDefaultAdmin(t *testing.T) {
	st := openTestStore(t)
	admins, err := st.ListAdmins(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(admins) != 0 {
		t.Fatalf("fresh database seeded %d admin accounts; no default account is allowed", len(admins))
	}
}

func TestOverviewAndDeviceOnline(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	const now = int64(1_000_000)
	activeID := make([]byte, 16)
	activeID[0] = 1
	revokedID := make([]byte, 16)
	revokedID[0] = 2

	_, err := st.db.ExecContext(ctx,
		`INSERT INTO members(device_id,group_id,name,platform,id_pub,x_pub,capabilities,joined_at_ms,last_seen_ms,state,revoked_at_ms)
		 VALUES (?,?,?,?,?,?,?,?,?,?,?),
		        (?,?,?,?,?,?,?,?,?,?,?)`,
		activeID, make([]byte, 16), "Laptop", 0, make([]byte, 32), make([]byte, 32), 3, 500, now-1000, 0, nil,
		revokedID, make([]byte, 16), "Old phone", 3, make([]byte, 32), make([]byte, 32), 1, 400, now-1000, 1, now-500,
	)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.ExecContext(ctx,
		`INSERT INTO envelopes(envelope_id,msg_id,sender,group_id,epoch,body_type,sent_at_ms,ttl_ms,expires_at_ms,received_at_ms,body,body_len,state)
		 VALUES (1,?,?,?,1,16,?,1000,?,?,?,?,0)`,
		make([]byte, 16), activeID, make([]byte, 16), now-100, now+900, now, []byte("ciphertext"), 120); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.ExecContext(ctx,
		"INSERT INTO envelope_recipients(envelope_id,device_id,state) VALUES (1,?,0),(1,?,2)",
		activeID, revokedID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.ExecContext(ctx,
		`INSERT INTO chunks(chunk_id,epoch,cipher_len,plain_len,created_at_ms,last_used_ms) VALUES (?,1,?,?,?,?)`,
		make([]byte, 32), 200, 180, now, now); err != nil {
		t.Fatal(err)
	}
	if err := st.AppendAudit(ctx, now-10, activeID, "clip.put", "event-1", "ok", ""); err != nil {
		t.Fatal(err)
	}

	o, err := st.Overview(ctx, now, now-30_000, 10_000)
	if err != nil {
		t.Fatal(err)
	}
	if o.Queue.Pending != 1 || o.Queue.Acked != 1 || o.Queue.TotalEnvelopes != 1 || o.Queue.ActiveEnvelopes != 1 {
		t.Fatalf("unexpected queue summary: %+v", o.Queue)
	}
	if o.Storage.ChunkBytes != 200 || o.Storage.EnvelopeBytes != 120 || o.Storage.UsedBytes != 320 || o.Storage.ChunkCount != 1 {
		t.Fatalf("unexpected storage summary: %+v", o.Storage)
	}
	if o.Devices.Total != 2 || o.Devices.Active != 1 || o.Devices.Online != 1 || o.Devices.Revoked != 1 {
		t.Fatalf("unexpected device summary: %+v", o.Devices)
	}
	if o.Audit.Last24h != 1 {
		t.Fatalf("audit 24h = %d", o.Audit.Last24h)
	}

	devices, err := st.ListDevices(ctx, now-30_000)
	if err != nil {
		t.Fatal(err)
	}
	if len(devices) != 2 || !devices[0].Online || devices[0].DeviceID != "01000000000000000000000000000000" {
		t.Fatalf("unexpected devices: %+v", devices)
	}
	if devices[1].Online || devices[1].State != 1 {
		t.Fatalf("revoked device should not be online: %+v", devices[1])
	}
}

func TestQueueCursorAndAuditPagination(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	for i := 0; i < 3; i++ {
		msg := make([]byte, 16)
		msg[0] = byte(i + 1)
		if _, err := st.db.ExecContext(ctx,
			`INSERT INTO envelopes(msg_id,sender,group_id,epoch,body_type,sent_at_ms,ttl_ms,received_at_ms,body,body_len)
			 VALUES (?,?,?,1,16,?,0,?,?,1)`,
			msg, make([]byte, 16), make([]byte, 16), 100+i, 200+i, []byte{1}); err != nil {
			t.Fatal(err)
		}
	}
	first, err := st.ListQueue(ctx, 2, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Items) != 2 || first.NextBeforeID == nil || first.Items[0].EnvelopeID != 3 {
		t.Fatalf("unexpected first queue page: %+v", first)
	}
	second, err := st.ListQueue(ctx, 2, *first.NextBeforeID)
	if err != nil {
		t.Fatal(err)
	}
	if len(second.Items) != 1 || second.Items[0].EnvelopeID != 1 || second.NextBeforeID != nil {
		t.Fatalf("unexpected second queue page: %+v", second)
	}

	for i, action := range []string{"admin.login.ok", "admin.login.fail", "admin.login.ok"} {
		if err := st.AppendAudit(ctx, int64(1000+i), nil, action, "admin", "ok", ""); err != nil {
			t.Fatal(err)
		}
	}
	audit, err := st.ListAudit(ctx, 2, 0, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(audit.Items) != 2 || audit.NextBeforeID == nil {
		t.Fatalf("unexpected audit page: %+v", audit)
	}
	okOnly, err := st.ListAudit(ctx, 10, 0, "admin.login.ok")
	if err != nil {
		t.Fatal(err)
	}
	if len(okOnly.Items) != 2 || okOnly.Items[0].Action != "admin.login.ok" {
		t.Fatalf("unexpected filtered audit: %+v", okOnly)
	}
}

func TestPurgeMemberQueuesRemovesOnlyTheRevokedRecipient(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	a, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	b, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	sender, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	group := memberID(0x01)
	for _, id := range []*identity.Identity{a, b, sender} {
		if err := st.CreateMember(ctx, Member{
			DeviceID: id.DeviceID, GroupID: group, Name: "member",
			IDPub: id.Ed25519Public, XPub: id.X25519Public, JoinedAtMs: 1000,
		}); err != nil {
			t.Fatal(err)
		}
	}
	env := testEnvelope(sender.DeviceID, group, memberID(0x90), [][]byte{a.DeviceID, b.DeviceID}, 1000, 0)
	if _, err := st.EnqueueEnvelope(ctx, env, 1000, 0); err != nil {
		t.Fatal(err)
	}
	grant := testGrant(t, a)
	if _, _, err := st.EnqueueKeyGrant(ctx, grant, sender.DeviceID, 1000, 0); err != nil {
		t.Fatal(err)
	}
	n, err := st.PurgeMemberQueues(ctx, a.DeviceID)
	if err != nil || n != 2 {
		t.Fatalf("PurgeMemberQueues = %d, %v, want 2", n, err)
	}
	items, err := st.ListQueuedEnvelopes(ctx, a.DeviceID, 1000, 10)
	if err != nil || len(items) != 0 {
		t.Fatalf("revoked recipient queue = %+v, %v", items, err)
	}
	items, err = st.ListQueuedEnvelopes(ctx, b.DeviceID, 1000, 10)
	if err != nil || len(items) != 1 {
		t.Fatalf("remaining recipient queue = %+v, %v", items, err)
	}
	grants, err := st.ListPendingKeyGrants(ctx, a.DeviceID, 1000, 10)
	if err != nil || len(grants) != 0 {
		t.Fatalf("revoked recipient grants = %+v, %v", grants, err)
	}
}
