import type {
  ReactTestInstance,
  ReactTestRenderer,
  ReactTestRendererJSON,
} from 'react-test-renderer';

export function isVisible(node: ReactTestInstance): boolean {
  let current: ReactTestInstance | null = node;
  while (current) {
    if (
      current.props['aria-hidden'] === true ||
      current.props.accessibilityElementsHidden === true
    ) {
      return false;
    }
    current = current.parent;
  }
  return true;
}

function stripHidden(
  node: ReactTestRendererJSON | string,
): ReactTestRendererJSON | string | null {
  if (typeof node === 'string') {
    return node;
  }
  if (
    node.props['aria-hidden'] === true ||
    node.props.accessibilityElementsHidden === true
  ) {
    return null;
  }
  const children =
    node.children
      ?.map(stripHidden)
      .filter(
        (child): child is ReactTestRendererJSON | string => child !== null,
      ) ?? null;
  return {...node, children};
}

/** React Navigation keeps inactive screens mounted but aria-hidden. */
export function visibleText(renderer: ReactTestRenderer): string {
  const json = renderer.toJSON();
  if (!json) {
    return '';
  }
  const visible = Array.isArray(json)
    ? json.map(stripHidden).filter(child => child !== null)
    : stripHidden(json);
  return JSON.stringify(visible);
}
