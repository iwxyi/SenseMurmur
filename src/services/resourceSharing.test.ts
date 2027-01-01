import { expect, it, vi } from 'vitest';
import { mergeAnalysis } from './resourceSharing';
import { documentPlan } from './resourceInsights';
import type { LibraryFile } from './resourceFiles';

vi.mock('./resourceSync', () => ({ canSync: () => false }));
vi.mock('./api', () => ({ api: {request:vi.fn()} }));

it('merges page checkpoints without overwriting newer manual permissions', () => {
  const doc = documentPlan({},true,8,true);
  const part = (number:number) => ({number,summary:'图册',category:'服装',tags:[],tokens:600,visual:true});
  const file: LibraryFile = { key:'test',name:'图册.pdf',sizeBytes:5,pending:false,updatedAt:1,
    edits:{ editedAt:12, access:{scope:'manual'} }, sharedAt:12, documentIndex:{ ...doc, parts:[part(1),part(2)] } };
  const result = mergeAnalysis(file,{ key:file.key,revision:4,data:{
    edits:{ editedAt:10, access:{scope:'all'} }, stamp:{ version:2,model:'test',fields:[],time:13 },
    documentIndex:{ ...doc,parts:[part(2),part(3)] },semanticSummary:'服装图册',
  } });
  expect(result.edits?.access?.scope).toBe('manual');
  expect(result.sharedRevision).toBe(4);
  expect(result.syncedAt).toBeUndefined();
  expect(result.documentIndex?.parts.map(p => p.number).sort()).toEqual([1,2,3]);
});
