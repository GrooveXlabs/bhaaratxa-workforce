/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

export type StudioThemeId = 'bhaaratxa_modern' | 'cyber_soc' | 'minimal_list';

export interface StudioThemePalette {
  readonly id: StudioThemeId;
  readonly label: string;
  readonly isCanvasEnabled: boolean;
  readonly background: string;
  readonly floorPrimary: string;
  readonly floorSecondary: string;
  readonly gridStroke: string;
  readonly wallFill: string;
  readonly wallStroke: string;
  readonly rugFill: string;
  readonly rugBorder: string;
  readonly deskBody: string;
  readonly deskTrim: string;
  readonly monitorIdle: string;
  readonly monitorActive: string;
  readonly labelText: string;
  readonly accentPrimary: string;
  readonly accentSuccess: string;
  readonly accentWarning: string;
  readonly accentDanger: string;
}

export const STUDIO_THEMES: Record<StudioThemeId, StudioThemePalette> = {
  bhaaratxa_modern: {
    id: 'bhaaratxa_modern',
    label: 'Bhaaratxa Obsidian Studio',
    isCanvasEnabled: true,
    background: '#0A0A0A',
    floorPrimary: '#0E1015',
    floorSecondary: '#11141B',
    gridStroke: 'rgba(255, 255, 255, 0.045)',
    wallFill: '#181B23',
    wallStroke: 'rgba(255, 255, 255, 0.14)',
    rugFill: '#151824',
    rugBorder: 'rgba(245, 158, 11, 0.34)',
    deskBody: '#1D212B',
    deskTrim: 'rgba(255, 255, 255, 0.16)',
    monitorIdle: '#162032',
    monitorActive: '#10B981',
    labelText: '#A1A1AA',
    accentPrimary: '#3B82F6',
    accentSuccess: '#10B981',
    accentWarning: '#F59E0B',
    accentDanger: '#EF4444',
  },
  cyber_soc: {
    id: 'cyber_soc',
    label: 'Tactical Cyber SOC',
    isCanvasEnabled: true,
    background: '#050A12',
    floorPrimary: '#08111E',
    floorSecondary: '#0A1525',
    gridStroke: 'rgba(56, 189, 248, 0.08)',
    wallFill: '#0F1C30',
    wallStroke: 'rgba(56, 189, 248, 0.25)',
    rugFill: '#0B1728',
    rugBorder: 'rgba(20, 184, 166, 0.38)',
    deskBody: '#112236',
    deskTrim: 'rgba(56, 189, 248, 0.28)',
    monitorIdle: '#122740',
    monitorActive: '#38BDF8',
    labelText: '#94A3B8',
    accentPrimary: '#0EA5E9',
    accentSuccess: '#14B8A6',
    accentWarning: '#F59E0B',
    accentDanger: '#F43F5E',
  },
  minimal_list: {
    id: 'minimal_list',
    label: 'Minimal List',
    isCanvasEnabled: false,
    background: '#0A0A0A',
    floorPrimary: '#0A0A0A',
    floorSecondary: '#0D0D10',
    gridStroke: 'rgba(255, 255, 255, 0.06)',
    wallFill: '#141418',
    wallStroke: 'rgba(255, 255, 255, 0.08)',
    rugFill: '#121216',
    rugBorder: 'rgba(255, 255, 255, 0.08)',
    deskBody: '#141418',
    deskTrim: 'rgba(255, 255, 255, 0.1)',
    monitorIdle: '#1F2937',
    monitorActive: '#10B981',
    labelText: '#A1A1AA',
    accentPrimary: '#3B82F6',
    accentSuccess: '#10B981',
    accentWarning: '#F59E0B',
    accentDanger: '#EF4444',
  },
};
