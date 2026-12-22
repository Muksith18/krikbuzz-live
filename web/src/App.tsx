import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './auth';
import { Layout } from './components/Layout';
import { Home } from './pages/Home';
import { Match } from './pages/Match';
import { AuthPage } from './pages/Auth';
import { Admin } from './pages/Admin';
import { Status } from './pages/Status';

function NotFound() {
  return (
    <div className="space-y-3">
      <h1 className="font-score text-4xl font-bold">Page not found</h1>
      <p className="text-haze">That page doesn&apos;t exist.</p>
      <Link to="/" className="underline underline-offset-4">
        Go to the match list
      </Link>
    </div>
  );
}

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Layout>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/match/:id" element={<Match />} />
            <Route path="/login" element={<AuthPage mode="login" />} />
            <Route path="/signup" element={<AuthPage mode="signup" />} />
            <Route path="/admin" element={<Admin />} />
            <Route path="/status" element={<Status />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Layout>
      </BrowserRouter>
    </AuthProvider>
  );
}
