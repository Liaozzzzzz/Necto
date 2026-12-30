// Package chunk implements deterministic FastCDC chunking and the
// convergent chunk encryption from docs/transfer.md §2–§3.
package chunk

import (
	"bytes"
	"encoding/binary"
	"io"

	"github.com/liaozzzzzz/necto/core/crypto"
)

const (
	// MinSize is the smallest produced chunk except for the final chunk.
	MinSize = 64 << 10 // 64 KiB
	// AvgSize is the FastCDC target size and the normalization threshold.
	AvgSize = 256 << 10 // 256 KiB
	// MaxSize is the largest chunk (and stays well below the 1 MiB frame cap).
	MaxSize = 512 << 10 // 512 KiB
)

// gearTable is deterministic across Go and future TS implementations:
//
//	gear[i] = little_endian_u64(BLAKE3("necto/1/chunker/gear" ‖ byte(i))[:8])
var gearTable [256]uint64

func init() {
	for i := 0; i < 256; i++ {
		sum := crypto.Hash([]byte("necto/1/chunker/gear"), []byte{byte(i)})
		gearTable[i] = binary.LittleEndian.Uint64(sum[:8])
	}
}

// FastCDC normalized masks. Before AvgSize the larger mask (20 bits) makes a
// cut less likely; from AvgSize onward the 17-bit mask makes it more likely.
// Together with the MaxSize cap this keeps chunk sizes around 256 KiB.
const (
	maskBeforeAvg uint64 = (1 << 20) - 1
	maskAfterAvg  uint64 = (1 << 17) - 1
)

// Chunker streams chunks from an io.Reader. Call Next until io.EOF. Each
// returned slice is owned by the caller and remains valid across calls.
//
// The chunking rule for one chunk is:
//  1. Start the Gear hash at zero and roll it over bytes 0..MinSize-1.
//  2. From the byte at index MinSize-1 onward, cut after position i (producing
//     a chunk of i+1 bytes) when (hash & mask) == 0. Sizes below AvgSize use
//     maskBeforeAvg; sizes at/above AvgSize use maskAfterAvg.
//  3. If no cut occurred by MaxSize bytes, end the chunk at MaxSize.
//  4. The final chunk may be shorter than MinSize.
type Chunker struct {
	r          io.Reader
	buf        []byte
	eof        bool
	emptyReads int
	storedErr  error
}

// NewChunker returns a streaming chunker for r.
func NewChunker(r io.Reader) *Chunker { return &Chunker{r: r} }

// Next returns the next chunk, or io.EOF at end of input.
func (c *Chunker) Next() ([]byte, error) {
	if c.storedErr != nil {
		err := c.storedErr
		c.storedErr = nil
		return nil, err
	}
	if err := c.fill(); err != nil {
		return nil, err
	}
	if len(c.buf) == 0 {
		return nil, io.EOF
	}
	cut := c.findCut()
	out := make([]byte, cut)
	copy(out, c.buf[:cut])
	n := copy(c.buf, c.buf[cut:])
	c.buf = c.buf[:n]
	return out, nil
}

// fill keeps at least MaxSize bytes buffered unless the reader reaches EOF.
func (c *Chunker) fill() error {
	const readStep = 64 << 10
	for len(c.buf) < MaxSize && !c.eof {
		old := len(c.buf)
		c.buf = append(c.buf, make([]byte, readStep)...)
		n, err := c.r.Read(c.buf[old:])
		c.buf = c.buf[:old+n]
		if err != nil {
			if err == io.EOF {
				c.eof = true
				break
			}
			return err
		}
		if n == 0 {
			c.emptyReads++
			if c.emptyReads > 100 {
				return io.ErrNoProgress
			}
			continue
		}
		c.emptyReads = 0
	}
	return nil
}

func (c *Chunker) findCut() int {
	limit := len(c.buf)
	if limit > MaxSize {
		limit = MaxSize
	}
	if limit <= MinSize {
		return limit
	}
	var fp uint64
	for i := 0; i < MinSize-1; i++ {
		fp = (fp << 1) + gearTable[c.buf[i]]
	}
	for i := MinSize - 1; i < limit; i++ {
		fp = (fp << 1) + gearTable[c.buf[i]]
		size := i + 1
		mask := maskBeforeAvg
		if size >= AvgSize {
			mask = maskAfterAvg
		}
		if fp&mask == 0 {
			return size
		}
	}
	return limit
}

// Split is the in-memory convenience form of Chunker. It returns nil for an
// empty input.
func Split(data []byte) ([][]byte, error) {
	c := NewChunker(bytes.NewReader(data))
	var out [][]byte
	for {
		part, err := c.Next()
		if err == io.EOF {
			return out, nil
		}
		if err != nil {
			return nil, err
		}
		out = append(out, part)
	}
}
