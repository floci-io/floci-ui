# Console navigation

Use the cloud selector in the header to move between AWS, Azure, GCP and OCI. When the target cloud supports the service you are viewing, the console opens that service. Otherwise it opens the target cloud's Console Home. Settings offers the same cloud selection.

On AWS pages, the header also shows the active region. Select another region to scope resource requests to it. A saved selection persists across reloads and cloud switches; its accented border and tooltip identify it as an override of the console default. The region control is hidden for other clouds. AWS account selection remains in Settings.

The sidebar and Console Home show available services by default, including services with no resources. Expand **Unavailable** to inspect services that the emulator cannot serve and their reasons. Searching services expands matching unavailable entries automatically. Availability comes from the API service catalog.

## Before and after

The same OCI runtime and desktop viewport, before and after this change:

| Before | After |
|---|---|
| ![Console before: unavailable services mixed into navigation](images/navigation-before.png) | ![Console after: available services and header cloud selector](images/navigation-after.png) |

## AWS region and mobile header

The AWS messaging view below uses a real queue in the selected region. The phone view shows the header at 320 pixels in dark mode.

![AWS header with a persisted region override](images/navigation-region.png)

<img src="images/navigation-mobile.png" alt="Cloud and region controls on a narrow mobile screen" width="320" />
