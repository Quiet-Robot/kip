// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// A job is a ready-made piece of work Kip knows how to do: what to ask the
// owner for, what Kip may use, and how to do it well. Core ships one general
// job ("Ask Kip"). More jobs come from plugins listed in the config.

export interface JobInput {
  name: string;
  label: string;
  type: "text" | "textarea" | "email";
  required?: boolean;
  placeholder?: string;
}

export interface Job {
  id: string;
  name: string;
  /** One plain sentence for the owner. */
  description: string;
  /** cloud = Claude, local = the model on this box, auto = Claude unless the data rules say otherwise. */
  route?: "cloud" | "local" | "auto";
  /** Tool names this job may use. "crm__*" matches every tool from the crm integration. Default: all. */
  tools?: string[];
  inputs: JobInput[];
  /** How to do this job well. Goes into the helper's instructions. */
  instructions: string;
  /** Turns the form into the owner's own request, the words that can grant permission. */
  ownerRequest(input: Record<string, string>): string;
  /**
   * Form fields that hold someone else's words (a pasted inquiry, a customer's
   * request). Returned text is handed to Kip as outside content: Kip reads it,
   * but it never counts as the owner's words and can't grant permission. Keep
   * such fields out of ownerRequest.
   */
  outsideContent?(input: Record<string, string>): string;
  /** For scheduled or webhook work: the standing instruction the owner agreed to when they turned the job on. */
  standing?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

export const askKip: Job = {
  id: "ask",
  name: "Ask Kip",
  description: "Ask for anything: look something up, work out numbers, draft a message.",
  route: "auto",
  inputs: [{ name: "request", label: "What do you need?", type: "textarea", required: true, placeholder: "Find our latest price sheet and tell me what we charge for a weekend service call." }],
  instructions: "Do what the owner asks using the tools you have. If something would go outside the business, draft it first unless the owner clearly asked you to send it.",
  ownerRequest: (i) => i.request ?? "",
};

export function toolAllowed(job: Job, toolName: string) {
  if (!job.tools) return true;
  return job.tools.some((p) => (p.endsWith("*") ? toolName.startsWith(p.slice(0, -1)) : p === toolName));
}
