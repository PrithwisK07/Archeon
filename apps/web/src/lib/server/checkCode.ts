import ts from 'typescript';
import { HttpError } from './http';

/** Refuses files that don't parse. The rest of the project was generated, so only these can be broken. */
export function assertFilesParse(files: Record<string, string>): void {
  const problems = Object.entries(files).flatMap(([path, content]) => {
    const { diagnostics = [] } = ts.transpileModule(content, { fileName: path, reportDiagnostics: true });
    return diagnostics.slice(0, 1).map((d) => {
      const line = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 1;
      return `${path}, line ${line}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`;
    });
  });
  if (problems.length > 0) {
    throw new HttpError(422, `Fix this code before exporting. ${problems.join(' ')}`, 'INVALID_CODE');
  }
}
