export interface TreeNode {
  name: string;
  path: string;
  isFolder: boolean;
  children: TreeNode[];
}

/**
 * Converts flat file paths into a nested folder/file tree.
 */
export function buildFileTree(filePaths: string[]): TreeNode[] {
  const root: TreeNode[] = [];

  for (const fullPath of filePaths) {
    const parts = fullPath.split('/');
    let currentLevel = root;
    let currentPath = '';

    parts.forEach((part, idx) => {
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      const isFolder = idx < parts.length - 1;

      let existing = currentLevel.find(
        (n) => n.name === part && n.isFolder === isFolder
      );
      if (!existing) {
        existing = {
          name: part,
          path: currentPath,
          isFolder,
          children: [],
        };
        currentLevel.push(existing);
      }
      currentLevel = existing.children;
    });
  }

  const order = ['prisma', 'src', 'scripts'];
  const rank = (node: TreeNode) => {
    if (!node.isFolder) return order.length + 1;
    const index = order.indexOf(node.name);
    return index === -1 ? order.length : index;
  };

  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      const difference = rank(a) - rank(b);
      if (difference !== 0) return difference;
      return a.name.localeCompare(b.name);
    });
    nodes.forEach((n) => {
      if (n.isFolder) sortNodes(n.children);
    });
  };

  sortNodes(root);
  return root;
}

const LANGUAGES: Record<string, { monaco: string; label: string }> = {
  ts: { monaco: 'typescript', label: 'TypeScript' },
  prisma: { monaco: 'graphql', label: 'Prisma' },
  json: { monaco: 'json', label: 'JSON' },
  sql: { monaco: 'sql', label: 'PostgreSQL' },
  md: { monaco: 'markdown', label: 'Markdown' },
  toml: { monaco: 'ini', label: 'TOML' },
  example: { monaco: 'ini', label: 'ENV' },
};

export const fileLanguage = (path: string) =>
  LANGUAGES[path.split('.').pop() ?? ''] ?? { monaco: 'plaintext', label: 'Text' };
