import { Outlet } from 'react-router-dom';
import Sidebar from '../organisms/Sidebar';
import TopHeader from '../organisms/TopHeader';
import IdleLogout from '../organisms/IdleLogout';

export default function AppLayout() {
  return (
    <div className="wrapper">
      <Sidebar />
      <main className="main-content">
        <TopHeader />
        <IdleLogout />
        <div className="content-area">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
