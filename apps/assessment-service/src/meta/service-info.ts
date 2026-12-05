export interface ServiceInfo {
  service: string;
  title: string;
  phase: number;
}

export const SERVICE_INFO = Symbol('SERVICE_INFO');
