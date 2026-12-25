import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { ChambersLayout } from './components/layout/ChambersLayout';
import { DashboardPage } from './pages/dashboard';
import { DocumentsPage, DocumentViewerPage } from './pages/documents';
import { UploadPage } from './pages/upload';
import { SummaryPage } from './pages/summary';
import {DraftsPage} from './pages/drafts/DraftsPage';
const DraftEditorPage=React.lazy(()=>import('./pages/drafts/DraftEditorPage').then(module=>({default:module.DraftEditorPage})));
import { SearchPage } from './pages/search';
import { MattersPage } from './pages/matters/MattersPage';
import { MatterPage } from './pages/matters/MatterPage';
import { SettingsPage } from './pages/settings';
import { PortalPage } from './pages/portal';
import { LoginPage, RegisterPage, ForgotPasswordPage } from './pages/auth';
import { AuthProvider, useAuth } from './services/AuthContext';

function PublicAccountRoute({ children }: { children: React.ReactNode }) {
  const { config } = useAuth();
  return config.registrationEnabled ? <>{children}</> : <Navigate to="/auth/login" replace />;
}

export const App: React.FC = () => {
  return (
    <BrowserRouter>
      <AuthProvider>
      <Routes>
        <Route
          path="/"
          element={
            <ChambersLayout>
              <DashboardPage />
            </ChambersLayout>
          }
        />
        <Route
          path="/documents"
          element={
            <ChambersLayout>
              <DocumentsPage />
            </ChambersLayout>
          }
        />
        <Route
          path="/documents/:id"
          element={
            <ChambersLayout hideFooter>
              <DocumentViewerPage />
            </ChambersLayout>
          }
        />
        <Route
          path="/upload"
          element={
            <ChambersLayout>
              <UploadPage />
            </ChambersLayout>
          }
        />
        <Route
          path="/summary/:id"
          element={
            <ChambersLayout>
              <SummaryPage />
            </ChambersLayout>
          }
        />
        <Route
          path="/search"
          element={
            <ChambersLayout>
              <SearchPage />
            </ChambersLayout>
          }
        />
        <Route
          path="/settings"
          element={
            <ChambersLayout>
              <SettingsPage />
            </ChambersLayout>
          }
        />
        <Route
          path="/portal"
          element={
            <ChambersLayout>
              <PortalPage />
            </ChambersLayout>
          }
        />

        <Route path="/matters" element={<ChambersLayout><MattersPage/></ChambersLayout>}/>
        <Route path="/matters/:id" element={<ChambersLayout><MatterPage/></ChambersLayout>}/>
        <Route path="/drafts" element={<ChambersLayout><DraftsPage/></ChambersLayout>}/>
        <Route path="/drafts/:id" element={<ChambersLayout hideFooter><React.Suspense fallback={<div className="lx-route-state" role="status">Opening drafting workspace.</div>}><DraftEditorPage/></React.Suspense></ChambersLayout>}/>
        <Route path="/auth/login" element={<LoginPage />} />
        <Route path="/auth/register" element={<PublicAccountRoute><RegisterPage /></PublicAccountRoute>} />
        <Route path="/auth/forgot-password" element={<PublicAccountRoute><ForgotPasswordPage /></PublicAccountRoute>} />
        <Route path="/summary" element={<ChambersLayout><SummaryPage /></ChambersLayout>} />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
};

export default App;
