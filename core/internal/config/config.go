// Package config loads hazelminx-core settings from flags and environment.
//
// Precedence: command-line flag > HAZELMINX_* environment variable > default.
// Secrets never live here; this is bootstrap configuration only.
package config

import (
	"errors"
	"flag"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// Config is the bootstrap configuration of hazelminx-core.
type Config struct {
	// ListenAddr is the management HTTP listener, e.g. "127.0.0.1:9800".
	ListenAddr string
	// AgentListenAddr is the TLS listener agents dial (ticket 007). Agents
	// connect out to it, so nodes need no inbound port; this one port on the
	// Core is reachable from the nodes.
	AgentListenAddr string
	// DataDir holds the platform database, job records and state (37 章：/var/lib/hazelminx).
	DataDir string
	// LogFormat is "json" (default) or "text".
	LogFormat string
	// PublicOrigin is the address users open the panel at, e.g.
	// "https://panel.example.com". Passkeys are bound to its host name.
	// Empty derives it from each request.
	PublicOrigin string
	// DiscardIncompleteNodePKI lets this start set aside the leftover half
	// of a node PKI and create a new one (flag only; see ticket 123).
	DiscardIncompleteNodePKI bool
	// TakeOverControl makes this start issue a new control generation
	// (flag only; ticket 090.1, decision 0040).
	TakeOverControl bool
}

// Defaults match the install layout in engineering/architecture.md and spec chapter 37.
var Defaults = Config{
	ListenAddr:      "127.0.0.1:9800",
	AgentListenAddr: "0.0.0.0:9801",
	DataDir:         "/var/lib/hazelminx",
	LogFormat:       "json",
}

// Load parses args (without the program name) and the environment.
func Load(args []string, getenv func(string) string) (Config, error) {
	cfg := Defaults
	if v := getenv("HAZELMINX_LISTEN_ADDR"); v != "" {
		cfg.ListenAddr = v
	}
	if v := getenv("HAZELMINX_AGENT_LISTEN"); v != "" {
		cfg.AgentListenAddr = v
	}
	if v := getenv("HAZELMINX_DATA_DIR"); v != "" {
		cfg.DataDir = v
	}
	if v := getenv("HAZELMINX_LOG_FORMAT"); v != "" {
		cfg.LogFormat = v
	}
	if v := getenv("HAZELMINX_PUBLIC_ORIGIN"); v != "" {
		cfg.PublicOrigin = v
	}

	fs := flag.NewFlagSet("hazelminx-core", flag.ContinueOnError)
	fs.StringVar(&cfg.ListenAddr, "listen", cfg.ListenAddr, "management HTTP listen address")
	fs.StringVar(&cfg.AgentListenAddr, "agent-listen", cfg.AgentListenAddr, "agent channel TLS listen address")
	fs.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "platform data directory")
	fs.StringVar(&cfg.LogFormat, "log-format", cfg.LogFormat, "log format: json or text")
	fs.StringVar(&cfg.PublicOrigin, "public-origin", cfg.PublicOrigin, "address users open the panel at, e.g. https://panel.example.com (passkeys bind to its host)")
	fs.BoolVar(&cfg.DiscardIncompleteNodePKI, "discard-incomplete-node-pki", false, "recovery: if only one of the two node PKI secrets exists and no node has been added, set it aside and create a new node PKI")
	fs.BoolVar(&cfg.TakeOverControl, "take-over-control", false, "takeover: issue a new control generation so nodes refuse commands from any earlier HazelminX server. Use after restoring a backup, once the old server is known to be stopped")
	if err := fs.Parse(args); err != nil {
		return Config{}, err
	}
	return cfg, cfg.validate()
}

func (c Config) validate() error {
	var errs []error
	if !strings.Contains(c.ListenAddr, ":") {
		errs = append(errs, fmt.Errorf("listen address %q must be host:port", c.ListenAddr))
	}
	if !strings.Contains(c.AgentListenAddr, ":") {
		errs = append(errs, fmt.Errorf("agent listen address %q must be host:port", c.AgentListenAddr))
	}
	if c.AgentListenAddr == c.ListenAddr {
		errs = append(errs, fmt.Errorf("agent listen address %q must differ from the management listener", c.AgentListenAddr))
	}
	if !filepath.IsAbs(c.DataDir) {
		errs = append(errs, fmt.Errorf("data dir %q must be an absolute path", c.DataDir))
	}
	if c.LogFormat != "json" && c.LogFormat != "text" {
		errs = append(errs, fmt.Errorf("log format %q must be json or text", c.LogFormat))
	}
	if c.PublicOrigin != "" {
		if u, err := url.Parse(c.PublicOrigin); err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || (u.Path != "" && u.Path != "/") || u.RawQuery != "" {
			errs = append(errs, fmt.Errorf("public origin %q must look like https://panel.example.com", c.PublicOrigin))
		}
	}
	return errors.Join(errs...)
}

// DatabasePath is the platform SQLite file inside DataDir.
func (c Config) DatabasePath() string {
	return filepath.Join(c.DataDir, "core.db")
}

// MasterKeyPath is the master key file inside DataDir. It sits beside, not
// inside, the database (spec 35.2) and marks the directory as installed.
func (c Config) MasterKeyPath() string {
	return filepath.Join(c.DataDir, "master.key")
}

// EnvGetter adapts os.Getenv for Load.
func EnvGetter() func(string) string { return os.Getenv }
