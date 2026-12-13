export interface ClusterNodeStatus {
  name: string;
  uid: string;
  ready: boolean;
  heavy?: string | null;
  gpus: number;
}

export interface AgentCodeDescriptor {
  protocol: number;
  service: string;
  gpuResources: string[];
}

export interface GpuWorkloadRequest {
  name: string;
  imageDigest: string;
  command: string[];
  gpuResource?: "nvidia.com/gpu" | "amd.com/gpu" | "intel.com/gpu";
  gpuCount: number;
  memoryLimit: string;
  cpuLimit: string;
}

/**
 * Builds a D100-compliant general-purpose GPU container spec (never privileged, no hostPath,
 * non-root UID 1002, read-only rootfs, all capabilities dropped).
 */
export function buildD100GpuContainerSpec(req: GpuWorkloadRequest) {
  if (!req.imageDigest.includes("@sha256:")) {
    throw new Error("D100 admission requires an image pinned by @sha256 digest");
  }
  if (req.gpuCount < 1 || !Number.isInteger(req.gpuCount)) {
    throw new Error("gpuCount must be a positive integer");
  }
  const resourceName = req.gpuResource ?? "nvidia.com/gpu";
  return {
    name: req.name,
    image: req.imageDigest,
    command: req.command,
    securityContext: {
      runAsNonRoot: true,
      runAsUser: 1002,
      readOnlyRootFilesystem: true,
      allowPrivilegeEscalation: false,
      privileged: false,
      capabilities: { drop: ["ALL"] },
    },
    resources: {
      limits: {
        cpu: req.cpuLimit,
        memory: req.memoryLimit,
        [resourceName]: String(req.gpuCount),
      },
      requests: {
        cpu: req.cpuLimit,
        memory: req.memoryLimit,
        [resourceName]: String(req.gpuCount),
      },
    },
  };
}

/**
 * HTTP client for `mr-moqui` control plane (`/readyz`, `/.well-known/moqui/agent-code`, `/v1/cluster/status`).
 */
export class MoquiClusterClient {
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, fetchImpl: typeof fetch = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetchImpl = fetchImpl;
  }

  async readyz(): Promise<{ ready: boolean; postgres?: string }> {
    const res = await this.fetchImpl(`${this.baseUrl}/readyz`);
    return (await res.json()) as { ready: boolean; postgres?: string };
  }

  async descriptor(): Promise<AgentCodeDescriptor> {
    const res = await this.fetchImpl(`${this.baseUrl}/.well-known/moqui/agent-code`);
    if (!res.ok) throw new Error(`descriptor failed (${res.status})`);
    return (await res.json()) as AgentCodeDescriptor;
  }

  async clusterStatus(): Promise<ClusterNodeStatus[]> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/cluster/status`);
    if (!res.ok) throw new Error(`clusterStatus failed (${res.status})`);
    const body = (await res.json()) as { nodes?: ClusterNodeStatus[] };
    return body.nodes ?? [];
  }
}
