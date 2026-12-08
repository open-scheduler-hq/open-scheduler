import { Route, Routes } from 'react-router';

/** The app's routes (M7 spec §9.2; part F plan, decision 1). Later tasks add the pages. */
export function AppRoutes() {
  return (
    <Routes>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

function NotFound() {
  return (
    <main>
      <h1>Page not found</h1>
    </main>
  );
}
