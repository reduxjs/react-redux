// Sidebar for the React Redux docs on the combined Redux docs site
// (https://redux.js.org/react-redux). The site's docs plugin instance for this
// library reads this file. It has no imports because it is loaded from a copy of
// this folder inside the redux repo's website build.

// The subset of Docusaurus's `SidebarsConfig` type that this file uses. The
// site build validates the full sidebar schema and that every doc id exists.
type SidebarItem =
  | string
  | { type: 'doc'; id: string; label?: string }
  | { type: 'link'; label: string; href: string }
  | {
      type: 'category'
      label: string
      collapsed?: boolean
      collapsible?: boolean
      link?: { type: 'doc'; id: string }
      items: SidebarItem[]
    }

const sidebars = {
  docs: [
    {
      type: 'category',
      label: 'Introduction',
      collapsed: false,
      items: [
        'introduction/getting-started',
        'introduction/why-use-react-redux',
      ],
    },
    {
      type: 'category',
      label: 'Tutorials',
      collapsed: false,
      items: [
        {
          type: 'link',
          label: 'Quick Start',
          href: '/tutorials/quick-start',
        },
      ],
    },
    {
      type: 'category',
      label: 'Using React Redux',
      collapsed: false,
      items: [
        'using-react-redux/accessing-store',
        'using-react-redux/choosing-a-selector-hook',
      ],
    },
    {
      type: 'category',
      label: 'API Reference',
      items: [
        {
          type: 'category',
          label: 'Components',
          collapsed: false,
          items: ['api/provider', 'api/SignalProvider'],
        },
        {
          type: 'category',
          label: 'Hooks',
          collapsed: false,
          link: { type: 'doc', id: 'api/hooks' },
          items: [
            'api/useSelector',
            'api/useDispatch',
            'api/useStore',
            'api/useSliceTrackedSelector',
            'api/useSignalSelector',
          ],
        },
        {
          type: 'category',
          label: 'Other',
          collapsed: false,
          items: ['api/unwrap', 'api/batch'],
        },
      ],
    },
    {
      type: 'category',
      label: 'Legacy: connect',
      collapsed: true,
      items: [
        'api/connect',
        'using-react-redux/connect-mapstate',
        'using-react-redux/connect-mapdispatch',
        'using-react-redux/usage-with-typescript',
        'tutorials/connect',
      ],
    },
    {
      type: 'category',
      label: 'Guides',
      items: [
        {
          type: 'link',
          label: 'Troubleshooting',
          href: '/usage/troubleshooting',
        },
      ],
    },
  ],
} satisfies Record<string, SidebarItem[]>

export default sidebars
