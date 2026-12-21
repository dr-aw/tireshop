// This job runs on a fresh runner. No build dependencies receive id-token: write.
module.exports = async function notify(
  { core, revision, version, marker, url },
  send = fetch,
) {
  if (
    !/^https:\/\/tireshop-requests-[a-z0-9.-]+\.run\.app$/.test(url) ||
    !/^[a-f0-9]{40}$/.test(revision) ||
    !/^\d+\.\d+\.\d+$/.test(version) ||
    marker.schema_version !== 2 ||
    marker.code !== revision ||
    marker.release !== version ||
    !marker.objects?.["index.html"]
  ) {
    throw Error("Publication does not match the approved release");
  }
  const token = await core.getIDToken("urn:tireshop:release:" + version);
  const response = await send(url + "/internal/notifications/release", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ version, revision }),
  });
  if (!response.ok || (await response.json()).ok !== true) {
    throw Error("Release notification failed (HTTP " + response.status + ")");
  }
};
