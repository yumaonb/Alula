// admin-navigation.ts — 后台导航路径匹配
// 用法：pages.ts 引入：import { getAdminActivePath } from './admin-navigation'

function normalizePath(path: string): string {
  return path.replace(/\/+$/, '') || '/';
}

export function getAdminActivePath(pathname: string, navigationPaths: string[]): string | null {
  const current = normalizePath(pathname);

  return (
    navigationPaths
      .map((path) => ({ path, target: normalizePath(path) }))
      .filter(({ target }) => {
        if (target === current) return true;
        if (target === '/admin') return false;
        return current.startsWith(`${target}/`);
      })
      .sort((left, right) => right.target.length - left.target.length)[0]?.path ?? null
  );
}
