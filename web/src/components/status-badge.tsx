import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { RUN_STATUS, RUN_TONE, TONE_CLASS, type Tone } from "@/lib/format";

export function ToneBadge({ tone, children, className }: { tone: Tone; children: React.ReactNode; className?: string }) {
  return (
    <Badge variant="outline" className={cn(TONE_CLASS[tone], className)}>
      {children}
    </Badge>
  );
}

export function RunStatusBadge({ status }: { status: string }) {
  return <ToneBadge tone={RUN_TONE[status] ?? "muted"}>{RUN_STATUS[status] ?? status}</ToneBadge>;
}
