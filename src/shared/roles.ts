/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

export type HairStyle = 'short' | 'parted' | 'bob' | 'curly' | 'bun' | 'fade';
export type OutfitStyle = 'hoodie' | 'blazer' | 'turtleneck' | 'vest' | 'utility';
export type AvatarAccessory = 'none' | 'glasses' | 'headset' | 'chai_mug';

export interface AgentAvatarConfig {
  skinTone: string;
  hairStyle: HairStyle;
  hairColor: string;
  outfitStyle: OutfitStyle;
  accentColor: string;
  accessory: AvatarAccessory;
}

export type OfficeZoneId =
  | 'command_suite'
  | 'engineering_pods'
  | 'qa_test_lab'
  | 'security_review_desk'
  | 'chai_arcade_lounge';

export interface RoleTemplate {
  roleId: string;
  title: string;
  defaultPersona: string;
  zone: OfficeZoneId;
  isOrchestrator: boolean;
  summary: string;
  defaultAvatar: AgentAvatarConfig;
}

/**
 * Twelve original Bhaaratxa engineering personas and studio role templates.
 * Zero third-party parody names or inherited character rosters.
 */
export const BHAARATXA_ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    roleId: 'engineering-lead',
    title: 'Engineering Lead / Orchestrator',
    defaultPersona: 'Arjun Mehta',
    zone: 'command_suite',
    isOrchestrator: true,
    summary: 'Decomposes sprint goals, coordinates task dependencies, and signs off architecture handoffs.',
    defaultAvatar: {
      skinTone: '#D69E74',
      hairStyle: 'parted',
      hairColor: '#1E1E24',
      outfitStyle: 'blazer',
      accentColor: '#3B82F6',
      accessory: 'glasses',
    },
  },
  {
    roleId: 'staff-frontend-architect',
    title: 'Staff Frontend Architect',
    defaultPersona: 'Priya Nair',
    zone: 'engineering_pods',
    isOrchestrator: false,
    summary: 'Designs accessible, high-FPS interactive UI surfaces, PixiJS/Canvas pipelines, and client stores.',
    defaultAvatar: {
      skinTone: '#C58B62',
      hairStyle: 'bun',
      hairColor: '#18181B',
      outfitStyle: 'turtleneck',
      accentColor: '#0EA5E9',
      accessory: 'glasses',
    },
  },
  {
    roleId: 'backend-systems-engineer',
    title: 'Backend & API Systems Engineer',
    defaultPersona: 'Kabir Sharma',
    zone: 'engineering_pods',
    isOrchestrator: false,
    summary: 'Builds resilient APIs, IPC mediators, persistence schemas, and deterministic state buses.',
    defaultAvatar: {
      skinTone: '#CFA07A',
      hairStyle: 'short',
      hairColor: '#27272A',
      outfitStyle: 'hoodie',
      accentColor: '#10B981',
      accessory: 'chai_mug',
    },
  },
  {
    roleId: 'security-appsec-auditor',
    title: 'Security & AppSec Auditor',
    defaultPersona: 'Vikram Rao',
    zone: 'security_review_desk',
    isOrchestrator: false,
    summary: 'Audits filesystem containment, CSP/IPC trust boundaries, credential vaults, and dependency CVEs.',
    defaultAvatar: {
      skinTone: '#B87D55',
      hairStyle: 'fade',
      hairColor: '#141418',
      outfitStyle: 'vest',
      accentColor: '#F59E0B',
      accessory: 'headset',
    },
  },
  {
    roleId: 'qa-test-automation-engineer',
    title: 'QA & Test Automation Engineer',
    defaultPersona: 'Ananya Iyer',
    zone: 'qa_test_lab',
    isOrchestrator: false,
    summary: 'Authors deterministic unit, integration, loopback harness, and regression verification suites.',
    defaultAvatar: {
      skinTone: '#D8A27A',
      hairStyle: 'bob',
      hairColor: '#241B19',
      outfitStyle: 'utility',
      accentColor: '#22C55E',
      accessory: 'none',
    },
  },
  {
    roleId: 'ai-tooling-engineer',
    title: 'AI/ML Agentic Tooling Engineer',
    defaultPersona: 'Meera Krishnan',
    zone: 'engineering_pods',
    isOrchestrator: false,
    summary: 'Tunes provider adapters, structured tool calling, prompt discipline, and cost telemetry.',
    defaultAvatar: {
      skinTone: '#C1865E',
      hairStyle: 'curly',
      hairColor: '#1F1A1C',
      outfitStyle: 'hoodie',
      accentColor: '#6366F1',
      accessory: 'headset',
    },
  },
  {
    roleId: 'devops-release-sre',
    title: 'DevOps & Release SRE',
    defaultPersona: 'Rohan Deshmukh',
    zone: 'qa_test_lab',
    isOrchestrator: false,
    summary: 'Hardens CI/CD workflows, native addon packaging, NSIS installers, and process lifecycle recovery.',
    defaultAvatar: {
      skinTone: '#CE946A',
      hairStyle: 'short',
      hairColor: '#222226',
      outfitStyle: 'utility',
      accentColor: '#EAB308',
      accessory: 'none',
    },
  },
  {
    roleId: 'systems-performance-engineer',
    title: 'Systems & Performance Engineer',
    defaultPersona: 'Kenji Takahashi',
    zone: 'engineering_pods',
    isOrchestrator: false,
    summary: 'Eliminates render jank, optimizes ring buffers, tunes ConPTY coalescing, and profiles hot paths.',
    defaultAvatar: {
      skinTone: '#E6B999',
      hairStyle: 'parted',
      hairColor: '#19191D',
      outfitStyle: 'turtleneck',
      accentColor: '#14B8A6',
      accessory: 'glasses',
    },
  },
  {
    roleId: 'data-telemetry-engineer',
    title: 'Data & Telemetry Engineer',
    defaultPersona: 'Tariq Al-Mansoor',
    zone: 'security_review_desk',
    isOrchestrator: false,
    summary: 'Designs append-only event ledgers, token accounting pipelines, and anomaly guardrails.',
    defaultAvatar: {
      skinTone: '#C99068',
      hairStyle: 'fade',
      hairColor: '#1A1817',
      outfitStyle: 'blazer',
      accentColor: '#38BDF8',
      accessory: 'none',
    },
  },
  {
    roleId: 'product-spec-analyst',
    title: 'Product & Spec Analyst',
    defaultPersona: 'Nandini Kulkarni',
    zone: 'command_suite',
    isOrchestrator: false,
    summary: 'Synthesizes technical requirements into clean acceptance criteria and verifiable sprint tasks.',
    defaultAvatar: {
      skinTone: '#D49B74',
      hairStyle: 'bun',
      hairColor: '#211B18',
      outfitStyle: 'blazer',
      accentColor: '#F97316',
      accessory: 'chai_mug',
    },
  },
  {
    roleId: 'integrations-sdk-engineer',
    title: 'Integrations & SDK Engineer',
    defaultPersona: 'Sofia Alvarez',
    zone: 'engineering_pods',
    isOrchestrator: false,
    summary: 'Builds webhook contracts, schema adapters, and SSRF-safe HTTP client connectors.',
    defaultAvatar: {
      skinTone: '#DBA47E',
      hairStyle: 'curly',
      hairColor: '#3B2820',
      outfitStyle: 'vest',
      accentColor: '#06B6D4',
      accessory: 'headset',
    },
  },
  {
    roleId: 'ux-accessibility-engineer',
    title: 'UX & Accessibility Engineer',
    defaultPersona: 'Maya Lin',
    zone: 'chai_arcade_lounge',
    isOrchestrator: false,
    summary: 'Ensures keyboard navigation, contrast discipline, low-power Minimal List views, and clarity.',
    defaultAvatar: {
      skinTone: '#E8BE9E',
      hairStyle: 'bob',
      hairColor: '#1B1B22',
      outfitStyle: 'turtleneck',
      accentColor: '#A855F7',
      accessory: 'glasses',
    },
  },
] as const;

export function findRoleTemplate(roleId: string): RoleTemplate | undefined {
  return BHAARATXA_ROLE_TEMPLATES.find((role) => role.roleId === roleId);
}
