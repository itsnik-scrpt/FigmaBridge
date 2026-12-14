/**
 * PatchEngine: maintains the last-synced IRDocument per documentId and
 * computes/applies RFC 6902 JSON Patch deltas between versions.
 * ------------------------------------------------------------------------
 * All state mutation happens synchronously within a single method call, so
 * despite Node's single-threaded execution model there is no possibility
 * of interleaved partial updates for a given documentId (no awaits occur
 * between reading and writing `documents`).
 */

import { applyJsonPatch, diffJson } from "./vendor/diff";
import type { IRDocument, JsonPatchOperation } from "./vendor/ir";
import { Logger, logger as defaultLogger } from "./logger";

export interface DeltaResult {
  /** True if there was no prior state and the caller must send a FULL_SYNC instead of a PATCH. */
  needsFullSync: boolean;
  patches: JsonPatchOperation[];
  /** Version number the emitted patches are based on (0 when needsFullSync is true). */
  baseVersion: number;
}

interface DocumentState {
  document: IRDocument;
  version: number;
}

export class PatchEngine {
  private readonly documents: Map<string, DocumentState> = new Map();
  private readonly log: Logger;

  constructor(log: Logger = defaultLogger) {
    this.log = log.child("patch-engine");
  }

  /**
   * Computes the delta required to bring the previously stored state for
   * `documentId` up to date with `incoming`. If no prior state exists,
   * returns `needsFullSync: true` and stores `incoming` as the new
   * baseline (version 1). Otherwise computes a JSON patch from the stored
   * document to `incoming`, stores `incoming` as the new baseline
   * (version + 1), and returns the patch ops with the pre-update version
   * as `baseVersion`.
   */
  computeDelta(documentId: string, incoming: IRDocument): DeltaResult {
    const existing = this.documents.get(documentId);

    if (!existing) {
      this.documents.set(documentId, { document: incoming, version: 1 });
      this.log.debug("no prior state for document; full sync required", { documentId });
      return { needsFullSync: true, patches: [], baseVersion: 0 };
    }

    const patches = diffJson(existing.document, incoming);
    const baseVersion = existing.version;
    this.documents.set(documentId, { document: incoming, version: existing.version + 1 });

    this.log.debug("computed delta", {
      documentId,
      baseVersion,
      newVersion: existing.version + 1,
      opCount: patches.length,
    });

    return { needsFullSync: false, patches, baseVersion };
  }

  /**
   * Applies `patches` to the stored document for `documentId` and stores
   * the result as the new baseline. Throws if there is no stored state to
   * apply against, or if the patch application itself fails (e.g. stale
   * base version, malformed pointer).
   */
  apply(documentId: string, patches: JsonPatchOperation[]): IRDocument {
    const existing = this.documents.get(documentId);
    if (!existing) {
      throw new Error(
        `PatchEngine.apply: no stored state for documentId '${documentId}'; a FULL_SYNC is required first`
      );
    }

    let updated: IRDocument;
    try {
      updated = applyJsonPatch(existing.document, patches) as IRDocument;
    } catch (err) {
      throw new Error(
        `PatchEngine.apply: failed to apply patch for documentId '${documentId}': ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }

    this.documents.set(documentId, { document: updated, version: existing.version + 1 });
    return updated;
  }

  /** Replaces the stored state for `documentId` with `document` at version 1, bypassing diffing. */
  setState(documentId: string, document: IRDocument): void {
    this.documents.set(documentId, { document, version: 1 });
  }

  /** Returns the last-synced document for `documentId`, or null if none is stored. */
  getState(documentId: string): IRDocument | null {
    return this.documents.get(documentId)?.document ?? null;
  }

  /** Returns the current version counter for `documentId`, or 0 if none is stored. */
  getVersion(documentId: string): number {
    return this.documents.get(documentId)?.version ?? 0;
  }

  /** Clears stored state for `documentId`, forcing the next computeDelta call to require a full sync. */
  reset(documentId: string): void {
    this.documents.delete(documentId);
  }

  /** Returns all documentIds currently tracked. */
  listDocumentIds(): string[] {
    return Array.from(this.documents.keys());
  }
}
