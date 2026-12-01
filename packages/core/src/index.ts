// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
export { createKip, loadConfig, type Kip, type KipConfig } from "./app.ts";
export { createServer, gatewaySignature, GATEWAY_MAX_AGE_MS, type ServerOptions } from "./web/server.ts";
export { Engine, type RunRow, type RunStatus } from "./engine.ts";
export { Checker, DEFAULT_POLICY, PolicyError, validatePolicy, quoteIsGenuine, recipientsOf, ungrounded, type CheckInput, type ContactBook, TOOL_MODES, type ToolMode, type Policy, type Verdict } from "./checker.ts";
export { DataRules, DEFAULT_RULES, type DataRule } from "./datarules.ts";
export { Audit } from "./audit.ts";
export { Models, DEFAULT_CLOUD_MODEL, DEFAULT_DECIDER_MODEL, plainError, type ModelConfig, type RouteConfig, type Route, type Role } from "./models.ts";
export { PRESETS, PROVIDER_NAMES, providerId, backendReady, keyEnvName, ModelConfigError, ChatClient, ProviderError, type BackendConfig, type Preset } from "./providers.ts";
export { QuietRobotSandboxes, LocalDevRunner, sandboxFromEnv, type SandboxRunner } from "./sandbox.ts";
export { askKip, toolAllowed, type Job, type JobInput } from "./jobs.ts";
export { builtinTools, indexFolder, addDocument, type Mailer } from "./tools/builtin.ts";
export { defineTool, str, clip, type Tool, type Risk, type ToolContext } from "./tools/types.ts";
export { loadIntegration, type IntegrationConfig } from "./integrations.ts";
export { and, or, not, evaluate, guard, allows, checkExamples, leanOf, describe as describeLogic, describeRule, validateRules, toNumber, RuleError, type Truth, type Expr, type Lean, type LogicRule, type RuleExample, type Facts } from "./logic.ts";
export { splitShell, commandsOf, startsWithPattern, type CommandPattern, type Commands } from "./commands.ts";
export {
  ClaudeReviewer, ModelReviewer, HttpReviewer, reviewerFrom, reviewerSettings, settle, parseReview, reviewPrompt, ReviewerError, DEFAULT_REVIEWER, REVIEWER_SYSTEM,
  type Reviewer, type Review, type ReviewRequest, type ReviewerSettings, type RiskLevel, type Authorization, type ReviewOutcome,
} from "./reviewer.ts";
export { Decider, DecideError, validateQuestion, DECIDE_LIMITS, type Question, type Answer } from "./decide.ts";
export { calibrate, pCovered, type Calibration, type CalibrationPoint } from "./calibration.ts";
export { DecisionShare, Scrubber, shareFromEnv, type DecisionRecord, type ShareConfig, type ShareOutcome } from "./sharing.ts";
export { all, one, run, now, newId, openDb, type Db } from "./db.ts";
export { NoulChecker, fastFrom, fastSettings, fastPolicyFromEnv, actionText as fastActionText, FastError, DEFAULT_FAST, FAST_QUESTION, type FastChecker, type FastSettings, type FastAnswer, type FastRequest } from "./fast.ts";
export { recordMismatch, readMismatch, ownerFiles, nearMissNames, lookalikeFiles, wipedFields, editDistance } from "./records.ts";
export { detailMismatch, ownerTimes, ownerDates, ownerAmounts } from "./details.ts";
export { routerSettings, RouterError, MonthlyCount, DEFAULT_ROUTER, DEFAULT_ESCALATE_MODEL, type RouterSettings } from "./router.ts";
export { Apprentice, apprenticeSettings, questionOf, ApprenticeError, DEFAULT_APPRENTICE, ANSWERS as APPRENTICE_ANSWERS, type ApprenticeSettings, type Answer as ApprenticeAnswer, type LogEntry as ApprenticeLogEntry, type Question as ApprenticeQuestion, type Recommendation, type RecKind, type ApplyHooks } from "./apprentice.ts";
