// Command necto is the local Necto operator CLI. It owns admin-account
// management on the server and file-based device pairing commands.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/auth"
	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/store"
	"github.com/liaozzzzzz/necto/core/version"
	"golang.org/x/term"
)

const usageText = `necto — local Necto operator CLI

Usage:
  necto [--config path] admin add <username>
  necto [--config path] admin passwd <username>
  necto [--config path] admin disable <username>
  necto [--config path] admin enable <username>
  necto [--config path] admin list [--json]
  necto [--config path] [--keyfile path] pair bootstrap [--hub ws(s)://.../ws/v1] [--sas] [--ttl 5m]
  necto [--config path] [--keyfile path] pair invite [--sas] [--host host:port] [--web-port n] [--ttl 5m]
  necto [--config path] [--keyfile path] pair join <necto://pair?...> [--hub ws(s)://.../ws/v1] [--sas]
  necto [--config path] pair bind-token [--ttl 10m]
  necto [--config path] [--keyfile path] send <file> [--timeout 15s]
  necto [--config path] [--keyfile path] folder [--once] [--timeout 30s]
  necto [--config path] [--keyfile path] key rotate
  necto [--config path] [--keyfile path] revoke <device_id_hex> [--yes]
  necto --version

Only the local server operator can manage admin-console accounts. Passwords are
read from the terminal (or stdin when piped) and never accepted as arguments.
They must contain at least 10 characters.

Device status/clip/file IPC commands are still pending. Admin web login only
unlocks read-only dashboard access; sending requires member/SAS unlock.
`

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	configDefault := os.Getenv("NECTO_CONFIG")
	if configDefault == "" {
		configDefault = config.DefaultConfigPath()
	}
	global := flag.NewFlagSet("necto", flag.ContinueOnError)
	global.SetOutput(os.Stderr)
	configPath := global.String("config", configDefault, "path to necto.toml")
	keyfile := global.String("keyfile", "", "path to the 32-byte KEK keyfile (default <storage.root>/master.key)")
	showVersion := global.Bool("version", false, "print version and exit")
	global.Usage = func() { fmt.Fprint(os.Stderr, usageText) }
	if err := global.Parse(args); err != nil {
		return 2
	}
	if *showVersion {
		fmt.Println("necto", version.Version)
		return 0
	}
	rest := global.Args()
	if len(rest) == 0 {
		fmt.Fprint(os.Stderr, usageText)
		return 0
	}
	if rest[0] == "help" || rest[0] == "--help" || rest[0] == "-h" {
		fmt.Fprint(os.Stderr, usageText)
		return 0
	}
	if rest[0] != "admin" && rest[0] != "pair" && rest[0] != "key" && rest[0] != "revoke" && rest[0] != "send" && rest[0] != "folder" {
		fmt.Fprintf(os.Stderr, "necto: command %q is not implemented in this milestone\n", rest[0])
		fmt.Fprintln(os.Stderr, "Try `necto help`.")
		return 1
	}
	explicit := os.Getenv("NECTO_CONFIG") != "" || flagWasSet(global, "config")
	switch rest[0] {
	case "pair":
		return runPair(*configPath, explicit, *keyfile, rest[1:])
	case "key":
		return runKey(*configPath, explicit, *keyfile, rest[1:])
	case "revoke":
		return runRevoke(*configPath, explicit, *keyfile, rest[1:])
	case "send":
		return runSend(*configPath, explicit, *keyfile, rest[1:])
	case "folder":
		return runFolder(*configPath, explicit, *keyfile, rest[1:])
	default:
		return runAdmin(*configPath, explicit, rest[1:])
	}
}

func runAdmin(configPath string, explicit bool, args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "Usage: necto admin <add|passwd|disable|enable|list> <username>")
		return 2
	}
	action := args[0]
	cfg, _, err := config.Load(configPath, explicit)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(cfg.Storage.Root, "hub.db"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer st.Close()
	authService, err := auth.New(st)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	reader := bufio.NewReader(os.Stdin)

	switch action {
	case "add":
		if len(args) != 2 {
			fmt.Fprintln(os.Stderr, "Usage: necto admin add <username>")
			return 2
		}
		username := args[1]
		if err := auth.ValidateUsername(username); err != nil {
			fmt.Fprintln(os.Stderr, "necto:", err)
			return 2
		}
		if _, err := st.GetAdmin(ctx, username); err == nil {
			fmt.Fprintf(os.Stderr, "necto: admin %q already exists\n", username)
			return 1
		} else if !errors.Is(err, store.ErrNotFound) {
			fmt.Fprintln(os.Stderr, "necto:", err)
			return 1
		}
		password, err := promptPasswordTwice(reader)
		if err != nil {
			fmt.Fprintln(os.Stderr, "necto:", err)
			return 1
		}
		if err := authService.AddAdmin(ctx, username, password); err != nil {
			fmt.Fprintln(os.Stderr, "necto:", err)
			return 1
		}
		fmt.Fprintf(os.Stderr, "Admin %q created. Sign in at the server admin page; no default account exists.\n", username)
		return 0
	case "passwd":
		if len(args) != 2 {
			fmt.Fprintln(os.Stderr, "Usage: necto admin passwd <username>")
			return 2
		}
		username := args[1]
		if _, err := st.GetAdmin(ctx, username); err != nil {
			fmt.Fprintln(os.Stderr, "necto:", err)
			return 1
		}
		password, err := promptPasswordTwice(reader)
		if err != nil {
			fmt.Fprintln(os.Stderr, "necto:", err)
			return 1
		}
		if err := authService.SetPassword(ctx, username, password); err != nil {
			fmt.Fprintln(os.Stderr, "necto:", err)
			return 1
		}
		fmt.Fprintf(os.Stderr, "Password changed for %q; all existing sessions were revoked.\n", username)
		return 0
	case "disable", "enable":
		if len(args) != 2 {
			fmt.Fprintf(os.Stderr, "Usage: necto admin %s <username>\n", action)
			return 2
		}
		username := args[1]
		if action == "disable" {
			err = authService.DisableAdmin(ctx, username)
		} else {
			err = authService.EnableAdmin(ctx, username)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "necto:", err)
			return 1
		}
		fmt.Fprintf(os.Stderr, "Admin %q %sd.\n", username, action)
		return 0
	case "list":
		jsonOut := false
		for _, arg := range args[1:] {
			if arg == "--json" {
				jsonOut = true
			} else {
				fmt.Fprintf(os.Stderr, "necto: unexpected argument %q\n", arg)
				return 2
			}
		}
		admins, err := authService.ListAdmins(ctx)
		if err != nil {
			fmt.Fprintln(os.Stderr, "necto:", err)
			return 1
		}
		if jsonOut {
			type row struct {
				Username    string `json:"username"`
				Disabled    bool   `json:"disabled"`
				CreatedAtMs int64  `json:"created_at_ms"`
				LastLoginMs *int64 `json:"last_login_ms"`
			}
			rows := make([]row, 0, len(admins))
			for _, a := range admins {
				rows = append(rows, row{a.Username, a.Disabled, a.CreatedAtMs, a.LastLoginMs})
			}
			_ = json.NewEncoder(os.Stdout).Encode(rows)
			return 0
		}
		if len(admins) == 0 {
			fmt.Println("No admin accounts. Create one with `necto admin add <username>`.")
			return 0
		}
		for _, a := range admins {
			status := "active"
			if a.Disabled {
				status = "disabled"
			}
			last := "never"
			if a.LastLoginMs != nil {
				last = time.UnixMilli(*a.LastLoginMs).UTC().Format(time.RFC3339)
			}
			fmt.Printf("%s\t%s\tlast_login=%s\n", a.Username, status, last)
		}
		return 0
	default:
		fmt.Fprintf(os.Stderr, "necto admin: unknown action %q\n", action)
		return 2
	}
}

func promptPasswordTwice(reader *bufio.Reader) (string, error) {
	first, err := readPassword(reader, "Password: ")
	if err != nil {
		return "", err
	}
	if err := auth.ValidatePassword(first); err != nil {
		return "", err
	}
	second, err := readPassword(reader, "Repeat password: ")
	if err != nil {
		return "", err
	}
	if first != second {
		return "", errors.New("passwords do not match")
	}
	return first, nil
}

func readPassword(reader *bufio.Reader, prompt string) (string, error) {
	fmt.Fprint(os.Stderr, prompt)
	fd := int(os.Stdin.Fd())
	if term.IsTerminal(fd) {
		raw, err := term.ReadPassword(fd)
		fmt.Fprintln(os.Stderr)
		if err != nil {
			return "", err
		}
		return string(raw), nil
	}
	line, err := reader.ReadString('\n')
	if err != nil && len(line) == 0 {
		return "", errors.New("no password provided on stdin")
	}
	// Do not echo a newline on behalf of piped input.
	return strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r"), nil
}

func flagWasSet(fs *flag.FlagSet, name string) bool {
	set := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == name {
			set = true
		}
	})
	return set
}
