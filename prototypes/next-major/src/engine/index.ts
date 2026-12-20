/**
 * The template engine's next-major API (contract 1.0 draft), as
 * '@accordproject/template-engine' resolves to it in this repository
 * (tsconfig.json paths, vitest.config.ts alias).
 *
 * For templates:   defineLogic, Self, ClauseHandle
 * For hosts:       loadLibrary / loadArchive, loadAgreement, instantiate, trigger
 * For tests:       TestHost (with TestRecords), TrustLayer, TestPasskey, TestIssuer
 */
export { defineLogic, Logic, isLogic } from './logic.js';
export type { Self, ProviderSelf, FactsShape, DocumentsShape, ClauseHandle, DocumentHandle, TextDocumentHandle, Drafted, ApiShape, RequestOf, ResponseFor, AnySelf } from './self.js';
export { deepFreeze } from './self.js';

export { instantiate, trigger, draftInstance, draftWith, isCommitted, isRejection, isFault, ENGINE, SEMANTICS_VERSION, EngineFault } from './trigger.js';
export type { Result, Inputs, HostFactInput } from './trigger.js';

export { loadAgreement, kebab, hostFactKey, AgreementError, implementsInterface, implementsNamespaceOf, implementsOperatorInterfaceOf } from './agreement.js';
export type { Agreement, AgreementSpec, AgreementDocumentSpec, AgreementTemplateRef, AgreementRecord, AgreementDocument, DocumentReference, ClauseSpec, Instance, SlotInstances, ResolvedRead, HostRead } from './agreement.js';

export { loadArchive, loadLibrary, archiveFrom, Library, templateHash, verifyArchive, ArchiveError, UNPINNED, SEMANTICS } from './archive.js';
export type { Archive, ArchiveFile, Manifest, SlotDeclaration, ReadDeclaration, DocumentDeclaration, TemplateRef } from './archive.js';

export { canonicalJson, sha256Hex, digestOf } from './canonical.js';
export { contentHash, hexOf, sameHash, type ContentHashValue, type HashInput } from './content-hash.js';
export { partyKey, partyName, sameParty, type PartyRefSpec } from './party.js';
export { canonicalText, formatDateTime, textHash, draftText, bindGrammar, DraftError } from './draft.js';
export type { DraftContext } from './draft.js';

export { models, modelsFor, baseModelFiles, interfaceSpecs, Models, ModelValidationError, repoPath } from './models.js';
export type { InterfaceSpec, MemberSpec, Declaration, Property, ModelFileSource } from './models.js';
export { lineageOf } from './factories.js';
export type { Typed } from './factories.js';

export { TrustLayer, TestPasskey, TestIssuer, PROFILES, systemPrincipal, verifyAssertion, verifyJws, challengeFor } from './trust.js';
export type { Attested, Caller, Signed, Verified, PasskeyCredential, WebAuthnAssertion, IssuerKey } from './trust.js';

export { TestHost, TestRecords, outcomeRequestId, MAX_ATTEMPTS } from './testing.js';
export type { As, SendOptions, HostOptions, EffectDeliverer, Delivery, RequestAttestation, SessionVector, VectorStep, LineageEntry, FactSupplier, CommitWindow } from './testing.js';
