package service

import "github.com/liaozzzzzz/necto/core/protocol"

func degradedKind(from *protocol.ClipKind) int {
	if from == nil {
		return 0
	}
	return int(*from)
}
