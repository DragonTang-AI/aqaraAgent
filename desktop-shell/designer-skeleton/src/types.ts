// 最小 HouseSpec 类型（兼容 house-plan-designer 的 spec-format）
export interface Opening { type: string; from: number; to: number; sill?: number; head?: number; hinge?: string; into?: [number, number] }
export interface Wall { a: [number, number]; b: [number, number]; t: number; bearing?: boolean; openings?: Opening[] }
export interface Room { at: [number, number]; name: string; area?: number; mat?: string }
export interface Furniture { key: string; at: [number, number]; rot?: number }
export interface HouseSpec {
  name: string; height?: number; phase?: string; style?: string;
  walls: Wall[]; rooms?: Room[]; furniture?: Furniture[];
  autoElec?: boolean; look?: Record<string, any>;
}

// 从 window.__PRESET__ 读取（与原设计器一致），也支持 URL ?spec=<path> 由外部注入
export function loadSpec(): HouseSpec | null {
  const preset = (window as any).__PRESET__;
  if (preset && (preset.spec || preset.plan)) return preset.spec || preset.plan;
  const inline = (window as any).__AQARA_SPEC__;
  if (inline) return inline as HouseSpec;
  return null;
}
