// T027 — Routes. Pages of later stories are placeholders until then; /admin (US2) will be loaded
// on demand so subscribers never download it.
import { createBrowserRouter } from 'react-router';
import Home from '../pages/Home';
import More from '../pages/More';
import NotFound from '../pages/NotFound';
import { Placeholder } from '../pages/Placeholder';
import Search from '../pages/Search';
import { Layout } from './Layout';

export const routes = [
  {
    path: '/',
    element: <Layout />,
    children: [
      { index: true, element: <Home /> },
      { path: 'search', element: <Search /> },
      { path: 'live', element: <Placeholder title="البث المباشر" text="القنوات المباشرة تظهر هنا." /> },
      { path: 'favorites', element: <Placeholder title="مفضلتي" text="الأعمال التي تضيفها للمفضلة تظهر هنا، محفوظة على جهازك." /> },
      { path: 'more', element: <More /> },
      { path: 'section/:id', element: <Placeholder title="القسم" text="أعمال القسم تظهر هنا." /> },
      { path: 'title/:id', element: <Placeholder title="العمل" text="تفاصيل العمل وزر التشغيل تظهر هنا." /> },
      { path: '*', element: <NotFound /> },
    ],
  },
];

export const createRouter = () => createBrowserRouter(routes);
