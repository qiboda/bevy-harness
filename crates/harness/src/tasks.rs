//! One owner (desktop or tool session), many independently controlled Cargo processes.
use crate::{
    project::Project,
    runner::{Runner, Spec, Summary},
};
use anyhow::{Context, Result, ensure};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

#[derive(Default)]
pub struct Tasks(Mutex<VecDeque<(String, Arc<Runner>)>>, bool);

impl Tasks {
    pub fn new(isolated: bool) -> Self {
        Self(Default::default(), isolated)
    }
    pub fn start(&self, project: &Project, spec: Spec, origin: &str) -> Result<Summary> {
        let mut jobs = self.0.lock().unwrap();
        let worker = Arc::new(Runner::default());
        let summary = worker.start_in(project, spec, origin, self.1)?;
        jobs.push_front((summary.id.clone(), worker));
        let mut finished = 0;
        jobs.retain(|(_, job)| {
            job.busy() || {
                finished += 1;
                finished <= 40
            }
        });
        Ok(summary)
    }

    pub fn list(&self) -> Vec<Summary> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(_, job)| job.poll(u64::MAX).map(|r| r.summary))
            .collect()
    }

    pub fn busy(&self) -> bool {
        self.0.lock().unwrap().iter().any(|(_, job)| job.busy())
    }

    pub fn get(&self, id: &str) -> Result<Arc<Runner>> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .find(|(key, _)| key == id)
            .map(|(_, job)| job.clone())
            .context("未找到属于当前会话的任务")
    }

    // Optional ids preserve single-job clients. Never guess between two live jobs.
    pub fn select(&self, id: Option<&str>) -> Result<Option<Arc<Runner>>> {
        if let Some(id) = id {
            return self.get(id).map(Some);
        }
        let jobs = self.0.lock().unwrap();
        let mut active = jobs.iter().filter(|(_, job)| job.busy());
        let job = active.next().or_else(|| jobs.front());
        ensure!(active.next().is_none(), "多个实例在运行，请指定 runId");
        Ok(job.map(|(_, job)| job.clone()))
    }

    // A live operation with an explicit id must never degrade to a manual connection.
    pub fn connection(
        &self,
        id: Option<&str>,
        fallback: u16,
    ) -> Result<(Option<Arc<Runner>>, u16)> {
        let job = self.select(id)?;
        if let Some(job) = job
            && let Some(report) = job.poll(u64::MAX)
            && report.summary.state == "running"
            && report.summary.managed_brp
        {
            let port = report
                .summary
                .brp_port
                .context("BRP 正在等待应用启动，请通过 bevy_status 查询 brpPort")?;
            return Ok((Some(job), port));
        }
        ensure!(id.is_none(), "指定任务已结束或没有托管连接");
        ensure!(fallback != 0, "独立工作区没有外部连接，请先启动自己的游戏");
        Ok((None, fallback))
    }

    pub fn verify_port(&self, id: Option<&str>, port: u16) -> Result<()> {
        let (job, actual) = self.connection(id, port)?;
        ensure!(
            port != 0 && actual == port && job.is_some() == id.is_some(),
            "运行任务已切换，请等待重新连接"
        );
        Ok(())
    }

    pub fn screenshot(&self, id: Option<&str>, fallback: u16) -> Result<crate::visual::Picture> {
        let (job, port) = self.connection(id, fallback)?;
        if let Some(job) = job {
            let summary = job.poll(u64::MAX).context("任务已结束")?.summary;
            return job.screenshot(port, Some(&summary.id));
        }
        crate::visual::live(port)
    }

    pub fn clear(&self) {
        self.0.lock().unwrap().retain(|(_, job)| job.busy());
    }

    pub fn shutdown(&self) {
        let jobs = self.0.lock().unwrap();
        for (_, job) in jobs.iter() {
            job.stop();
        }
        for (_, job) in jobs.iter() {
            job.shutdown();
        }
    }
}
