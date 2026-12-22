"use client";
import { Paperclip } from "lucide-react";
import { useFeedback } from "@/contexts/feedback";
import { download } from "@/services/api";
import { size } from "@/utils/format";

export function FileList({ files }: { files?: { id: string; name: string; size: number }[] }) {
  const { run } = useFeedback();
  return files?.length ? <ul className="mt-2 flex flex-wrap gap-2">{files.map((f) => <li key={f.id} className="max-w-full"><button type="button" onClick={() => run(() => download(`/services/files/${f.id}`))} className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-lg border border-line-strong px-3 text-sm font-medium hover:bg-brand-soft"><Paperclip className="size-3.5 shrink-0" /><span className="truncate">{f.name}</span><span className="shrink-0 text-ink-3">{size(f.size)}</span></button></li>)}</ul> : null;
}
