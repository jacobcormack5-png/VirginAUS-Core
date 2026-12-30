import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type Infraction = { id: string; userId: string; moderatorId: string; reason: string; category?: string; points?: number; createdAt: string };
export type StaffAction = { id: string; userId: string; moderatorId: string; action: "suspend" | "terminate"; reason: string; until?: string; createdAt: string };
export type Promotion = { id: string; userId: string; moderatorId: string; roleId: string; roleName: string; reason: string; createdAt: string };
export type Flight = { id: string; number: string; origin: string; destination: string; departure: string; aircraft: string; capacity: number; status: "scheduled" | "cancelled"; cancellationReason?: string; dispatcherId?: string; claimMessageId?: string; threadId?: string; allocationMessageId?: string; eventId?: string; allocations: Array<{ userId: string; role: string; allocatedBy: string; createdAt: string }> };
export type Loa = { id: string; userId: string; start: string; end: string; reason: string; status: "pending" | "approved" | "denied"; reviewerId?: string; reviewReason?: string; channelId?: string; messageId?: string; createdAt: string };
export type Profile = { userId: string; verified: boolean; status: "active" | "suspended" | "terminated"; department?: string; departmentRoleId?: string; verifiedAt?: string };

type Database = { infractions: Infraction[]; actions: StaffAction[]; promotions: Promotion[]; flights: Flight[]; loas: Loa[]; profiles: Record<string, Profile> };
const empty = (): Database => ({ infractions: [], actions: [], promotions: [], flights: [], loas: [], profiles: {} });

export class Store {
  private data: Database = empty();
  private queue: Promise<void> = Promise.resolve();
  constructor(private readonly path: string) {}

  async init() {
    await mkdir(dirname(this.path), { recursive: true });
    try { this.data = { ...empty(), ...JSON.parse(await readFile(this.path, "utf8")) }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; await this.save(); }
  }

  snapshot() { return structuredClone(this.data); }

  async update(change: (db: Database) => void) {
    // A failed mutation must reject only that command, not permanently poison
    // the serialization queue for every command that follows it.
    const operation = this.queue.catch(() => undefined).then(async () => {
      change(this.data);
      await this.save();
    });
    this.queue = operation.catch(() => undefined);
    await operation;
  }

  private async save() {
    const temp = `${this.path}.tmp`;
    await writeFile(temp, JSON.stringify(this.data, null, 2));
    await rename(temp, this.path);
  }
}

export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
