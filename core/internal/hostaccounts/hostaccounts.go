// Package hostaccounts reads a host's own users and groups and changes one of
// them (ticket 023.3, SYS-007). Reading is live: nothing is stored. Every
// change goes through a change plan and names the account by name and uid, so
// it is never made to another account that got the name meanwhile.
//
// A new password is kept encrypted until it is used, and erased then. The
// plan, the job and the audit log name the draft and never hold it.
package hostaccounts

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
	"github.com/HazelnutParadise/hazelminx/core/internal/secrets"
)

const (
	// Kind is the change plan kind, the job kind and the agent action.
	Kind = "host.account"
	// ResourceKind is what a job reserves, by name; the agent's action
	// declares the same.
	ResourceKind = "account"

	PermRead   = "host.accounts.read"
	PermManage = "host.accounts.manage"
	// ReadSubject is who the read grants are issued to.
	ReadSubject = "system:accounts"

	VerbCreate   = "create"
	VerbDisable  = "disable"
	VerbEnable   = "enable"
	VerbDelete   = "delete"
	VerbGroups   = "groups"
	VerbPassword = "password"
	VerbSudo     = "sudo"

	// readTimeout outlasts the ten seconds the executor looks for files.
	readTimeout = 30 * time.Second
	// maxViews is how many readings for people run at once on one host.
	maxViews      = 2
	grantLifetime = 5 * time.Minute

	// draftConsumer is the use scope of a password draft: a plan cannot be
	// made to read any other secret by naming its id.
	draftConsumer = "host:account-password"
	draftPrefix   = "account-password-draft/"
	// draftLifetime outlasts the longest plan and the wait for a node.
	draftLifetime = 3 * plans.MaxTTL

	// minPassword is counted in characters, maxPassword in bytes: PAM passes
	// no longer ones on.
	minPassword = 8
	maxPassword = 511
	maxGroups   = 32
)

// Errors of SavePassword.
var (
	ErrBadPassword = errors.New("hostaccounts: invalid password")
	// ErrNoAccount: the host has no such account, or another one has the
	// name now.
	ErrNoAccount = errors.New("hostaccounts: no such account on the host")
)

// Hub asks an agent (nodes.Hub).
type Hub interface {
	RequestAccounts(ctx context.Context, fingerprint string, grant protocol.ExecutorGrant) (*protocol.AccountReport, error)
	RequestAccountUse(ctx context.Context, fingerprint string, grant protocol.ExecutorGrant, name string) (*protocol.AccountUse, error)
}

// Vault keeps password drafts encrypted (secrets.Service).
type Vault interface {
	hostunits.Vault
	List(ctx context.Context) ([]secrets.Secret, error)
	Erase(ctx context.Context, id, actor string) error
}

// Service holds what the API, the plan kind and the job handler share.
type Service struct {
	Node   func(ctx context.Context, id string) (hostunits.Node, error)
	Hub    Hub
	Grants hostunits.Grants
	Steps  hostunits.Steps
	Vault  Vault

	once  sync.Once
	views *hostunits.Slots
}

func readFailure(ctx context.Context, err error) error {
	var unavailable *nodes.AccountsUnavailableError
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case errors.Is(err, nodes.ErrNodeOffline), errors.Is(err, nodes.ErrSessionClosed):
		return hostunits.NewFailure(hostunits.CodeNodeOffline, "the node's agent is not connected")
	case errors.Is(err, nodes.ErrAccountsUnsupported):
		return hostunits.NewFailure(hostunits.CodeAgentUnsupported, "the node's agent is too old for this; update it")
	case errors.As(err, &unavailable):
		return hostunits.NewFailure(unavailable.Code, unavailable.Message)
	default:
		return hostunits.NewFailure(hostunits.CodeNoAnswer, "the node did not answer in time")
	}
}

func (s *Service) read(ctx context.Context, ask func(context.Context, protocol.ExecutorGrant) error) error {
	g, err := s.Grants.Issue(ReadSubject, []string{PermRead}, time.Minute)
	if err != nil {
		return err
	}
	rctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	if err := ask(rctx, g); err != nil {
		return readFailure(ctx, err)
	}
	return nil
}

// Read asks the node for its accounts and groups. A node that could not be
// read is a *hostunits.Failure.
func (s *Service) Read(ctx context.Context, fingerprint string) (*protocol.AccountReport, error) {
	var r *protocol.AccountReport
	err := s.read(ctx, func(ctx context.Context, g protocol.ExecutorGrant) (err error) {
		r, err = s.Hub.RequestAccounts(ctx, fingerprint, g)
		return err
	})
	return r, err
}

// use asks what still uses the account a. The answer comes from the node: it
// must be about that account.
func (s *Service) use(ctx context.Context, fingerprint string, a protocol.Account) (*protocol.AccountUse, error) {
	var r *protocol.AccountUse
	err := s.read(ctx, func(ctx context.Context, g protocol.ExecutorGrant) (err error) {
		r, err = s.Hub.RequestAccountUse(ctx, fingerprint, g, a.Name)
		return err
	})
	if err == nil && (r.Account.Name != a.Name || r.Account.UID != a.UID) {
		return nil, hostunits.NewFailure(hostunits.CodeInvalidReport, "the node answered about another account than was asked")
	}
	return r, err
}

// View is Read for people looking at a page, at most maxViews at a time per
// host (see hostunits.Service.View).
func (s *Service) View(ctx context.Context, fingerprint string) (*protocol.AccountReport, error) {
	s.once.Do(func() { s.views = &hostunits.Slots{Max: maxViews, Wait: readTimeout} })
	release, err := s.views.Take(ctx, fingerprint)
	if err != nil {
		return nil, err
	}
	defer release()
	return s.Read(ctx, fingerprint)
}

// NewPassword is a password for one account, as its reader saw the account.
type NewPassword struct {
	UID      uint32 `json:"uid"`
	Password string `json:"password"`
}

type draft struct {
	NodeID string `json:"nodeId"`
	Name   string `json:"name"`
	NewPassword
}

// checkPassword applies the executor's rules. Its errors never repeat it.
func checkPassword(p string) error {
	switch {
	case !utf8.ValidString(p) || strings.ContainsFunc(p, unicode.IsControl):
		return fmt.Errorf("%w: it contains a control character", ErrBadPassword)
	case utf8.RuneCountInString(p) < minPassword:
		return fmt.Errorf("%w: it is shorter than %d characters", ErrBadPassword, minPassword)
	case len(p) > maxPassword:
		return fmt.Errorf("%w: it is longer than %d bytes", ErrBadPassword, maxPassword)
	}
	return nil
}

func find(accounts []protocol.Account, name string, uid uint32) *protocol.Account {
	i := slices.IndexFunc(accounts, func(a protocol.Account) bool { return a.Name == name && a.UID == uid })
	if i < 0 {
		return nil
	}
	return &accounts[i]
}

// SavePassword keeps a new password, encrypted, and returns the draft's id
// for a host.account plan with the verb password.
func (s *Service) SavePassword(ctx context.Context, n hostunits.Node, name string, in NewPassword, actor string) (string, error) {
	if err := checkPassword(in.Password); err != nil {
		return "", err
	}
	r, err := s.View(ctx, n.Fingerprint)
	if err != nil {
		return "", err
	}
	if find(r.Accounts, name, in.UID) == nil {
		return "", ErrNoAccount
	}
	v, err := json.Marshal(draft{NodeID: n.ID, Name: name, NewPassword: in})
	if err != nil {
		return "", err
	}
	exp := time.Now().Add(draftLifetime)
	sec, err := s.Vault.Create(ctx, secrets.CreateInput{Kind: secrets.KindGeneric, Name: draftPrefix + rand.Text(), Value: v,
		Scope: []string{draftConsumer}, ExpiresAt: &exp, Actor: actor})
	return sec.ID, err
}

// password opens p's draft. One for another account is as good as none.
func (s *Service) password(ctx context.Context, p Params) (string, error) {
	b, _, err := s.Vault.Reveal(ctx, secrets.RevealRequest{ID: p.Draft, Consumer: draftConsumer})
	if err != nil {
		return "", err
	}
	var d draft
	if json.Unmarshal(b, &d) != nil {
		// The parser's error could repeat a part of it.
		return "", errors.New("the draft is damaged")
	}
	if d.NodeID != p.NodeID || d.Name != p.Name || p.UID == nil || d.UID != *p.UID {
		return "", secrets.ErrNotFound
	}
	return d.Password, checkPassword(d.Password)
}

func noDraft(err error) bool {
	return errors.Is(err, secrets.ErrNotFound) || errors.Is(err, secrets.ErrOutOfScope) || errors.Is(err, secrets.ErrExpired)
}

// erase removes a used password, also when the job is being stopped. What
// cannot be erased now is erased by Purge.
func (s *Service) erase(ctx context.Context, p Params) {
	if p.Draft == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	// Only a draft of this account: the id comes from the plan's parameters.
	if _, err := s.password(ctx, p); err != nil {
		return
	}
	if err := s.Vault.Erase(ctx, p.Draft, ReadSubject); err != nil {
		slog.Error("a used account password was not erased", "draft", p.Draft, "error", err)
	}
}

// Purge erases expired drafts: of plans nobody approved and of jobs whose
// outcome stayed unknown.
func (s *Service) Purge(ctx context.Context) error {
	all, err := s.Vault.List(ctx)
	if err != nil {
		return err
	}
	var errs []error
	for _, sec := range all {
		if strings.HasPrefix(sec.Name, draftPrefix) && slices.Equal(sec.Scope, []string{draftConsumer}) && sec.ExpiresAt != nil && !sec.ExpiresAt.After(time.Now()) {
			errs = append(errs, s.Vault.Erase(ctx, sec.ID, ReadSubject))
		}
	}
	return errors.Join(errs...)
}

// RunPurger purges now and at every interval until ctx ends.
func (s *Service) RunPurger(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if err := s.Purge(ctx); err != nil && ctx.Err() == nil {
			slog.Error("expired account passwords were not erased", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// Params are a plan's and a job's parameters. Fingerprint is filled in when
// the plan becomes a job.
type Params struct {
	NodeID string `json:"nodeId"`
	Name   string `json:"name"`
	// UID is the account's own; only a new one has none.
	UID  *uint32 `json:"uid,omitempty"`
	Verb string  `json:"verb"`
	// FullName, Shell and Groups go with create.
	FullName string   `json:"fullName,omitempty"`
	Shell    string   `json:"shell,omitempty"`
	Groups   []string `json:"groups,omitempty"`
	// Add and Remove go with groups.
	Add    []string `json:"add,omitempty"`
	Remove []string `json:"remove,omitempty"`
	// Home, with delete, is the home directory to remove as well.
	Home string `json:"home,omitempty"`
	// Allow goes with sudo: give it, or take back what HazelminX gave.
	Allow *bool `json:"allow,omitempty"`
	// Draft goes with password.
	Draft       string `json:"draft,omitempty"`
	Fingerprint string `json:"fingerprint,omitempty"`
}

var (
	userName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.-]*\$?$`)
	newName  = regexp.MustCompile(`^[a-z_][a-z0-9_-]*$`)
)

// ValidName reports whether s can be an account's or a group's name.
func ValidName(s string) bool { return len(s) <= 32 && userName.MatchString(s) }

func absolute(p string) bool {
	return len(p) < 4096 && strings.HasPrefix(p, "/") && !strings.ContainsFunc(p, unicode.IsControl) &&
		!slices.ContainsFunc(strings.Split(p, "/"), func(c string) bool { return c == "." || c == ".." })
}

func groupNames(in []string) ([]string, error) {
	out := slices.Clone(in)
	slices.Sort(out)
	out = slices.Compact(out)
	if len(out) > maxGroups || slices.ContainsFunc(out, func(g string) bool { return !ValidName(g) }) {
		return nil, fmt.Errorf("%w: groups are at most %d names of groups on the host", plans.ErrInvalid, maxGroups)
	}
	return out, nil
}

func parse(raw json.RawMessage) (Params, error) {
	var p Params
	bad := func(why string) (Params, error) { return p, fmt.Errorf("%w: %s", plans.ErrInvalid, why) }
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if dec.Decode(&p) != nil {
		return bad("params are nodeId, name, uid, verb and what goes with the verb")
	}
	if p.NodeID == "" || !ValidName(p.Name) {
		return bad("nodeId and name are required, and name is an account name")
	}
	if (p.UID == nil) != (p.Verb == VerbCreate) {
		return bad("uid is required as the account list gives it, except for a new account, which has none")
	}
	// What does not go with the verb is refused, not ignored.
	rest := p
	rest.NodeID, rest.Name, rest.UID, rest.Verb, rest.Fingerprint = "", "", nil, "", ""
	switch p.Verb {
	case VerbCreate:
		rest.FullName, rest.Shell, rest.Groups = "", "", nil
		if !newName.MatchString(p.Name) || strings.HasPrefix(p.Name, "hazelminx") {
			return bad("a new account's name is lower-case letters, digits, _ and -, and not HazelminX's own")
		}
		if !absolute(p.Shell) {
			return bad("shell is one of the shells the account list gives")
		}
		if utf8.RuneCountInString(p.FullName) > 100 || strings.ContainsAny(p.FullName, ":,") || strings.ContainsFunc(p.FullName, unicode.IsControl) {
			return bad("fullName is at most 100 characters without a colon, a comma or control characters")
		}
	case VerbDisable, VerbEnable:
	case VerbDelete:
		rest.Home = ""
		if p.Home != "" && !absolute(p.Home) {
			return bad("home is the account's home directory, or left out to keep it")
		}
	case VerbGroups:
		rest.Add, rest.Remove = nil, nil
		if len(p.Add)+len(p.Remove) == 0 {
			return bad("name at least one group to add or remove")
		}
		if slices.ContainsFunc(p.Add, func(g string) bool { return slices.Contains(p.Remove, g) }) {
			return bad("a group is both added and removed")
		}
	case VerbPassword:
		rest.Draft = ""
		if p.Draft == "" {
			return bad("draft is the id of a saved password")
		}
	case VerbSudo:
		rest.Allow = nil
		if p.Allow == nil {
			return bad("allow is true or false")
		}
	default:
		return bad("verb is create, disable, enable, delete, groups, password or sudo")
	}
	if b, _ := json.Marshal(rest); string(b) != `{"nodeId":"","name":"","verb":""}` {
		return bad("a parameter does not go with the verb " + p.Verb)
	}
	for _, g := range []*[]string{&p.Groups, &p.Add, &p.Remove} {
		names, err := groupNames(*g)
		if err != nil {
			return p, err
		}
		*g = names
	}
	return p, nil
}

// act is the executor's spelling of what is done, and the part of the
// binding that names it.
func (p Params) act(password string) (params map[string]any, binding string) {
	list := func(g []string) []string { return append([]string{}, g...) }
	switch p.Verb {
	case VerbCreate:
		return map[string]any{"verb": p.Verb, "full_name": p.FullName, "shell": p.Shell, "groups": list(p.Groups)},
			"create:" + p.Shell + ":" + strings.Join(p.Groups, ",") + ":" + p.FullName
	case VerbDelete:
		if p.Home != "" {
			return map[string]any{"verb": p.Verb, "home": p.Home}, "delete:" + p.Home
		}
	case VerbGroups:
		return map[string]any{"verb": p.Verb, "add": list(p.Add), "remove": list(p.Remove)},
			"groups:" + strings.Join(p.Add, ",") + ":" + strings.Join(p.Remove, ",")
	case VerbPassword:
		return map[string]any{"verb": p.Verb, "password": password}, "password:" + shaOf(password)
	case VerbSudo:
		return map[string]any{"verb": p.Verb, "allow": *p.Allow}, "sudo:" + strconv.FormatBool(*p.Allow)
	}
	return map[string]any{"verb": p.Verb}, p.Verb
}

func shaOf(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

// Binding is the value a grant is bound to: this change to this account. The
// executor computes the same from the action it is asked to run.
func (p Params) Binding(password string) string {
	uid := "new"
	if p.UID != nil {
		uid = strconv.FormatUint(uint64(*p.UID), 10)
	}
	_, act := p.act(password)
	return shaOf("account_apply:" + p.Name + ":" + uid + ":" + act)
}
