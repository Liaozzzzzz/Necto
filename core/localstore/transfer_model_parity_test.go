package localstore

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"testing"
)

func goModelFields(t *testing.T, path, typeName string) []string {
	t.Helper()
	file, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	ast.Inspect(file, func(n ast.Node) bool {
		ts, ok := n.(*ast.TypeSpec)
		if !ok || ts.Name.Name != typeName {
			return true
		}
		st, ok := ts.Type.(*ast.StructType)
		if !ok {
			return true
		}
		for _, f := range st.Fields.List {
			for _, name := range f.Names {
				out = append(out, name.Name)
			}
		}
		return false
	})
	sort.Strings(out)
	return out
}

func tsInterfaceFields(t *testing.T, path, interfaceName string) []string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	bodyRe := regexp.MustCompile(`(?m)^export interface ` + regexp.QuoteMeta(interfaceName) + ` \{([\s\S]*?)^\}`)
	match := bodyRe.FindSubmatch(raw)
	if match == nil {
		t.Fatalf("interface %s not found in %s", interfaceName, path)
	}
	fieldRe := regexp.MustCompile(`(?m)^\s+([A-Za-z0-9_]+)\??:`)
	var out []string
	for _, m := range fieldRe.FindAllSubmatch(match[1], -1) {
		out = append(out, string(m[1]))
	}
	sort.Strings(out)
	return out
}

func normalizeTSName(goName string) string {
	name := strings.ToLower(goName[:1]) + goName[1:]
	return strings.ReplaceAll(name, "ID", "Id")
}

func TestTransferModelFieldsMatchAppLedger(t *testing.T) {
	const tsFile = "../../packages/core-ts/src/transfer_ledger.ts"
	goTransfer := goModelFields(t, "transfers.go", "Transfer")
	wantTransfer := tsInterfaceFields(t, tsFile, "TransferLedgerRow")
	for i := range goTransfer {
		goTransfer[i] = normalizeTSName(goTransfer[i])
	}
	if !reflect.DeepEqual(goTransfer, wantTransfer) {
		t.Fatalf("Transfer fields drift: Go=%v TS=%v", goTransfer, wantTransfer)
	}

	goTarget := goModelFields(t, "file_targets.go", "FileTarget")
	wantTarget := tsInterfaceFields(t, tsFile, "TargetLedgerRow")
	for i := range goTarget {
		goTarget[i] = normalizeTSName(goTarget[i])
	}
	if !reflect.DeepEqual(goTarget, wantTarget) {
		t.Fatalf("Target fields drift: Go=%v TS=%v", goTarget, wantTarget)
	}
}
