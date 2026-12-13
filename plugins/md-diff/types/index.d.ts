export type Op = 'same' | 'del' | 'add'

export type Segment = {
  text: string
  op: Op
  bold?: boolean
  italic?: boolean
  code?: boolean
  link?: boolean
}

export type RowKind = 'heading' | 'para' | 'list' | 'quote' | 'code' | 'table' | 'rule' | 'raw'

export type Row = {
  kind: RowKind
  prefix: string
  segments: Segment[]
  isChanged: boolean
  hasGap: boolean
}

export type Diff = {
  title: string
  rows: Row[]
  isExpanded: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'md-diff': { diff: Shaped<Diff | null> }
  }
}
