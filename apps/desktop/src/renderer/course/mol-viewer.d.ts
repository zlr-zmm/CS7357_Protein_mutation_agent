export type MolRepresentation = 'cartoon' | 'surface' | 'ball_and_stick';

export interface ReferenceViewer {
  setSites(sites: number[]): void;
  setRepresentation(mode: MolRepresentation): Promise<void>;
  setBackground(hex: string): void;
  snapshot(): Promise<string | null>;
  reset(): void;
  dispose(): void;
}

export interface StructureFile {
  id: string;
  source: string;
  filename: string;
  format: 'pdb' | 'cif';
  path: string;
  url?: string;
  title?: string;
  method?: string;
  resolution?: number;
  chain: string;
  chains: string[];
  chainCount: number;
  sites: number[];
}

export function createViewer(
  container: HTMLElement,
  file?: StructureFile,
  options?: { background?: string; representation?: MolRepresentation },
): Promise<ReferenceViewer>;
