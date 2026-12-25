package hostpackages

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/ProtonMail/go-crypto/openpgp"
	"github.com/ProtonMail/go-crypto/openpgp/armor"
	"github.com/ProtonMail/go-crypto/openpgp/packet"

	"github.com/HazelnutParadise/hazelminx/core/internal/netguard"
)

const (
	// maxKey is the executor's limit for the armored key.
	maxKey       = 64 << 10
	keyTimeout   = 20 * time.Second
	keyRedirects = 3
)

// ErrKey is why a signing key cannot be used; its text is for the caller and
// holds nothing a server answered.
var ErrKey = errors.New("the signing key cannot be used")

func badKey(why string) error { return fmt.Errorf("%w: %s", ErrKey, why) }

// KeyInfo is what a person compares before trusting a key.
type KeyInfo struct {
	// Fingerprint is upper-case hexadecimal without spaces.
	Fingerprint string     `json:"fingerprint"`
	Users       []string   `json:"users"`
	CreatedAt   time.Time  `json:"createdAt"`
	ExpiresAt   *time.Time `json:"expiresAt"`
	Revoked     bool       `json:"revoked"`
}

func (k KeyInfo) usable(now time.Time) bool {
	return !k.Revoked && (k.ExpiresAt == nil || k.ExpiresAt.After(now))
}

// SigningKey is a source's key file, armored, and every key in it.
type SigningKey struct {
	Key  string    `json:"key"`
	Keys []KeyInfo `json:"keys"`
}

// ParseKey reads a public key file, armored or not. A file with anything in
// it that could not be shown is refused: the host would trust that too.
func ParseKey(file []byte) (*SigningKey, error) {
	raw := file
	if bytes.Contains(file, []byte("-----BEGIN")) {
		b, err := armor.Decode(bytes.NewReader(file))
		if err != nil || b.Type != openpgp.PublicKeyType {
			return nil, badKey("it is not a PGP public key")
		}
		if raw, err = io.ReadAll(io.LimitReader(b.Body, maxKey+1)); err != nil {
			return nil, badKey("it is damaged")
		}
		if bytes.Count(file, []byte("-----BEGIN")) != 1 {
			return nil, badKey("the file holds more than one key block; give one")
		}
	}
	keys := 0
	for r := packet.NewOpaqueReader(bytes.NewReader(raw)); ; {
		p, err := r.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, badKey("it is not a PGP public key")
		}
		switch p.Tag {
		case 6:
			keys++
		case 2, 12, 13, 14, 17: // signature, trust, user, subkey, picture
		case 5, 7:
			return nil, badKey("it is a private key; give the public one and treat this one as leaked")
		default:
			return nil, badKey("it holds something other than public keys")
		}
	}
	entities, err := openpgp.ReadKeyRing(bytes.NewReader(raw))
	if err != nil || keys == 0 || len(entities) != keys {
		return nil, badKey("it holds a key that cannot be read, so its fingerprint cannot be shown")
	}
	out := &SigningKey{}
	for _, e := range entities {
		k := KeyInfo{Fingerprint: strings.ToUpper(hex.EncodeToString(e.PrimaryKey.Fingerprint)), Users: []string{},
			CreatedAt: e.PrimaryKey.CreationTime.UTC(), Revoked: len(e.Revocations) > 0}
		for _, id := range e.Identities {
			k.Users = append(k.Users, plain(id.Name))
		}
		if sig, err := e.PrimarySelfSignature(); err == nil && sig != nil && sig.KeyLifetimeSecs != nil && *sig.KeyLifetimeSecs > 0 {
			at := k.CreatedAt.Add(time.Duration(*sig.KeyLifetimeSecs) * time.Second)
			k.ExpiresAt = &at
		}
		slices.Sort(k.Users)
		out.Keys = append(out.Keys, k)
	}
	var b strings.Builder
	w, err := armor.Encode(&b, openpgp.PublicKeyType, nil)
	if err != nil {
		return nil, err
	}
	if _, err := w.Write(raw); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	out.Key = b.String() + "\n"
	if len(out.Key) > maxKey {
		return nil, badKey("it is longer than 64 KiB")
	}
	return out, nil
}

// plain is a key's user name for a single line.
func plain(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, strings.ToValidUTF8(s, "\uFFFD"))
	if r := []rune(s); len(r) > 200 {
		s = string(r[:200])
	}
	return s
}

// FetchKey gets a key file over https from a public address. Whatever is not
// a PGP public key is refused without a word about what it was.
func (s *Service) FetchKey(ctx context.Context, address string) (*SigningKey, error) {
	u, err := url.Parse(address)
	if err != nil || len(address) > 2048 || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Opaque != "" {
		return nil, badKey("its address starts with https:// and holds no user name")
	}
	s.once.Do(s.start)
	release, err := s.fetches.Take(ctx, "key")
	if err != nil {
		return nil, err
	}
	defer release()
	ctx, cancel := context.WithTimeout(ctx, keyTimeout)
	defer cancel()
	rt := s.KeyTransport
	if rt == nil {
		// No proxy: it would be the one to choose the address.
		rt = &http.Transport{DialContext: netguard.DialPublic, DisableKeepAlives: true, TLSHandshakeTimeout: 10 * time.Second}
	}
	c := &http.Client{Transport: rt, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if len(via) > keyRedirects || r.URL.Scheme != "https" || r.URL.User != nil {
			return errors.New("redirect refused")
		}
		return nil
	}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, badKey("its address cannot be read")
	}
	res, err := c.Do(req)
	switch {
	case errors.Is(err, netguard.ErrAddress):
		return nil, badKey("its address is inside a private network; paste the key instead")
	case err != nil:
		return nil, badKey("it could not be fetched from this address")
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 2*maxKey))
	if err != nil || res.StatusCode != http.StatusOK {
		return nil, badKey("it could not be fetched from this address")
	}
	return ParseKey(body)
}
