package install

import "testing"

func withVariant(t *testing.T, value string) {
	t.Helper()
	old := Variant
	t.Cleanup(func() { Variant = old })
	Variant = value
}

func TestProdIdentity(t *testing.T) {
	withVariant(t, Prod)
	if IsDev() || Suffix() != "" || Name() != "Necto" || DataName() != "necto" ||
		Identifier("com.necto.app") != "com.necto.app" {
		t.Fatalf("unexpected prod identity: name=%q data=%q id=%q", Name(), DataName(), Identifier("com.necto.app"))
	}
}

func TestDevIdentity(t *testing.T) {
	withVariant(t, Dev)
	if !IsDev() || Suffix() != "-dev" || Name() != "Necto Dev" || DataName() != "necto-dev" ||
		Identifier("com.necto.app") != "com.necto.app.dev" {
		t.Fatalf("unexpected dev identity: name=%q data=%q id=%q", Name(), DataName(), Identifier("com.necto.app"))
	}
}
