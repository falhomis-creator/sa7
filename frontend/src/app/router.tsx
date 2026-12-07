// T027 — Routes. Pages of later stories are placeholders until then.
// T068: /admin is a route of its own, outside the subscribers' frame, and its code is loaded with
// import() only when it is opened, so subscribers never download it. Nothing else may import
// from ../admin (tests/admin.test.tsx checks it).
import { createBrowserRouter } from 'react-router';
import Browse from '../pages/Browse';
import GetVlc from '../pages/GetVlc';
import Home from '../pages/Home';
import Live from '../pages/Live';
import More from '../pages/More';
import MyCards from '../pages/MyCards';
import NotFound from '../pages/NotFound';
import Request from '../pages/Request';
import Favorites from '../pages/Favorites';
import Help from '../pages/Help';
import History from '../pages/History';
import Search from '../pages/Search';
import Section from '../pages/Section';
import Tab from '../pages/Tab';
import Title from '../pages/Title';
import LivePlayer from '../player/LivePlayer';
import Watch from '../player/Player';
import { Layout } from './Layout';
import { Spinner } from './states';

export const routes = [
  {
    path: '/admin/*',
    HydrateFallback: Spinner,
    lazy: async () => ({ Component: (await import('../admin/AdminApp')).default }),
  },
  {
    path: '/',
    element: <Layout />,
    children: [
      { index: true, element: <Home /> },
      { path: 'search', element: <Search /> },
      { path: 'live', element: <Live /> },
      { path: 'live/:id', element: <LivePlayer /> },
      { path: 'favorites', element: <Favorites /> },
      { path: 'history', element: <History /> },
      { path: 'more', element: <More /> },
      { path: 'my-cards', element: <MyCards /> },
      { path: 'browse', element: <Browse /> },
      { path: 'tab/:id', element: <Tab /> },
      { path: 'section/:id', element: <Section /> },
      { path: 'title/:id', element: <Title /> },
      { path: 'watch/:id', element: <Watch /> },
      { path: 'get-vlc', element: <GetVlc /> },
      { path: 'help', element: <Help /> },
      { path: 'request', element: <Request /> },
      { path: '*', element: <NotFound /> },
    ],
  },
];

export const createRouter = () => createBrowserRouter(routes);
