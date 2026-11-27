import type { WorkRule } from "./schema.ts";

const DEFAULT_RULES: WorkRule[] = [
  {
    "id": "default-risk",
    "title": "Risk",
    "text": "Decide risk by what could go wrong and how far the change reaches. Do not decide by line count. Use small for contained, understood work that is easy to undo. Use high for payments, authentication, authorization, secrets, privacy, or work that can delete, overwrite, migrate or corrupt stored data. Shared behavior, APIs, dependencies and configuration need standard or high risk after checking their consumers. Use unknown when you cannot establish the risk.",
    "enabled": true,
    "positions": [
      "planner",
      "leader"
    ]
  },
  {
    "id": "default-plan-flags",
    "title": "Plan flags",
    "text": "Explain whether the work is visible, large, joins several parts, or changes design. If your reason says shared behavior or several parts are involved, set the matching flags. Name the affected files, callers and shared inputs.",
    "enabled": true,
    "positions": [
      "planner",
      "leader"
    ]
  },
  {
    "id": "default-review",
    "title": "Review",
    "text": "Read the actual change and its direct callers. Check the agreed result, failure cases, side effects, risk, file size and evidence. Report real problems beyond the acceptance criteria too. Do not call a check successful when it did not finish.",
    "enabled": true,
    "positions": [
      "reviewer1",
      "reviewer2",
      "final",
      "designFinal",
      "minimalReviewer",
      "leader"
    ]
  },
  {
    "id": "default-independent-review",
    "title": "Independent review",
    "text": "Use a fresh review session. A different model should review the code when one is available. Using the same model is allowed, but it is still a separate review session.",
    "enabled": true,
    "positions": [
      "reviewer1",
      "reviewer2",
      "final",
      "designFinal",
      "minimalReviewer",
      "leader"
    ]
  },
  {
    "id": "default-file-size",
    "title": "File size",
    "text": "Keep changed code files at or below 400 lines. Split a larger file before changing it. Generated, vendored, lock and data files are excluded.",
    "enabled": true,
    "positions": [
      "coder",
      "designCoder",
      "imageMaker",
      "socialMaker",
      "videoMaker",
      "fixer1",
      "fixer2",
      "minimalFixer",
      "planner",
      "reviewer1",
      "reviewer2",
      "final",
      "designFinal",
      "minimalReviewer",
      "leader"
    ]
  },
  {
    "id": "default-findings",
    "title": "Findings",
    "text": "Fix wrong behavior, crashes, lost data, security problems, money problems and anything the owner would notice. Pass only harmless findings, with a reason. Record each passed finding as PASSED: file:line, claim, reason. Review the whole passed list with the owner at the end.",
    "enabled": true,
    "positions": [
      "planner",
      "reviewer1",
      "reviewer2",
      "final",
      "designFinal",
      "minimalReviewer",
      "leader"
    ]
  }
];
export const defaultWorkRules = (): WorkRule[] => structuredClone(DEFAULT_RULES);
