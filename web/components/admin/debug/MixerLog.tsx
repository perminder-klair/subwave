'use client';

import { memo, useState } from 'react';
import { Checkbox } from '../../ui/checkbox';
import { Label } from '../../ui/label';
import { Terminal, TerminalContent } from '../../ai-elements/terminal';
import { Card } from '../ui';

/** The mixer's log. Memoised: the terminal parses its colours on every render. */
export const MixerLog = memo(function MixerLog({ log }: { log: string | undefined }) {
  const [autoScroll, setAutoScroll] = useState(true);
  return (
    <Card
      title="Liquidsoap log"
      sub="last 100 lines"
      className="flex h-[440px] flex-col"
      bodyClass="flex flex-1 flex-col min-h-0"
      right={
        <Label className="flex min-h-9 cursor-pointer items-center gap-1.5 text-[10px] tracking-[0.18em] text-muted uppercase sm:min-h-0">
          <Checkbox
            checked={autoScroll}
            onCheckedChange={v => setAutoScroll(v === true)}
          />
          auto-scroll
        </Label>
      }
    >
      <Terminal
        output={log || '— no log —'}
        autoScroll={autoScroll}
        className="min-h-0 flex-1 rounded-none border-separator-strong"
      >
        <TerminalContent className="max-h-none min-h-0 flex-1 p-2.5 text-[11px] leading-[1.6]" />
      </Terminal>
    </Card>
  );
});
