import vectors from '../../../tests/vectors/sensitive-01.json';
import {detectSensitiveText} from '@necto/core-ts';
import {detectClipboardSensitivity} from '@/services/clipboard-choice';

interface SharedClipboardCase {
  name: string;
  kind: string;
  text: string;
  html: string;
  rtf: string;
  sensitive: boolean;
  rule?: string;
}

interface SharedTextCase {
  name: string;
  text: string;
  sensitive: boolean;
  rule?: string;
}

const cases = (vectors as {clipboard_cases: SharedClipboardCase[]})
  .clipboard_cases;

test.each(cases)(
  'shared sensitive clipboard vector: $name',
  testCase => {
    const got = detectClipboardSensitivity({
      text: testCase.text || null,
      html: testCase.html || null,
      rtf: testCase.rtf || null,
    });

    expect({sensitive: got.sensitive, rule: got.rule ?? ''}).toEqual({
      sensitive: testCase.sensitive,
      rule: testCase.rule ?? '',
    });
  },
);

// The clipboard cases above only cover the representation-selection layer.
// text_cases pin the rule semantics itself (including the tightened sk-
// tail requirement), so the mobile bundle is asserted against the same
// expectations the Go core runs — see docs/clipboard.md.
const textCases = (vectors as {text_cases: SharedTextCase[]}).text_cases;

test.each(textCases)(
  'shared sensitive text vector: $name',
  testCase => {
    const got = detectSensitiveText(testCase.text);

    expect({sensitive: got.sensitive, rule: got.rule ?? ''}).toEqual({
      sensitive: testCase.sensitive,
      rule: testCase.rule ?? '',
    });
  },
);
