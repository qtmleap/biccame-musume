// List / 検索アーカイブの公開窓口。実装は post-archive-*.ts に分けてある。
export { parseArchivePage } from './post-archive-parser'
export { runArchive } from './post-archive-runner'
export { archiveQueryWindow, readArchiveScope, resolveArchiveScope } from './post-archive-scope'
export {
  type ArchiveAccount,
  ArchiveFailure,
  type ArchiveProgress,
  type ArchiveResult,
  type ArchiveRetry,
  type ArchiveScope,
  type ArchiveSource,
  archiveDiagnostic,
  type RowIndex,
  type ScopeOptions
} from './post-archive-types'
